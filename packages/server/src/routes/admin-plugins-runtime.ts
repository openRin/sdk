import type {
  FeatureManifest,
  InferOutput,
  PluginRuntimeInfoDTO,
  ThemeMetadata,
} from "@openrin/contracts";
import { PLUGIN_ID_REGEX, PluginConfigUpdateSchema } from "@openrin/contracts";
import {
  DEFAULT_PUBLIC_SITE_CONFIG,
  parseLockedModuleIds,
  resolveModuleStates,
  SETTING_KEYS,
  upsertSiteSettingsWithEpochBump,
} from "@openrin/core";
import { listAllOwnedPluginTables } from "@openrin/db";
import { getMigrationStatus } from "@openrin/db/migrations";
import {
  maskSecretFields,
  mergeSecretConfigUpdate,
  resolvePluginConfig,
  serializePluginConfigSchema,
  validatePluginConfig,
} from "@openrin/plugin-kernel/schema";
import type { ServerEnv } from "../env.ts";
import { invalidateServerPluginSnapshot, type ServerPluginHost } from "../host/plugin-host.ts";
import { Router } from "../host/router.ts";
import { AppError, validateJson } from "../infra/errors.ts";
import { safeJsonParse } from "../infra/utils.ts";
import { requirePermission } from "../middleware/auth.ts";
import { setCacheScope } from "../middleware/cache-scope.ts";
import {
  collectOrphanPluginData,
  getPluginPurgePreview,
  purgePluginDataById,
  readModuleOverrides,
  readPluginConfigsMap,
} from "./admin-plugins-purge.ts";
import { isModuleAdminOnly } from "./admin-system.ts";

export function createAdminPluginRuntimeRoutes(
  host: ServerPluginHost,
  themes: readonly ThemeMetadata[] = [],
  moduleManifests?: readonly FeatureManifest[],
  staticLockedIds: readonly string[] = [],
) {
  const app = new Router<ServerEnv>();

  app.get("/runtime", requirePermission("site:manage"), async (c) => {
    await host.reconcile(c.env, c.env.DB);
    const rawDb = c.get("rawDb");
    const manifests = moduleManifests ?? host.getAllManifests();
    const lockedIds = parseLockedModuleIds(c.env.RIN_FORCE_PLUGINS, manifests, staticLockedIds);

    let overrides: Partial<Record<string, boolean>> = {};
    let configsMap: Record<string, Record<string, unknown>> = {};
    let activeThemeRaw: string | undefined;
    let appliedMigrationNames: string[] = [];
    let registeredTableRows: Array<{ plugin_id: string; table_name: string }> | undefined;
    let sqliteTables: string[] | undefined;
    let pluginKvPluginIds: string[] | undefined;
    let pluginKvCounts: Map<string, number> | undefined;

    try {
      const [settingsRes, migRes, tblRes, masterRes, kvRes] = await rawDb.batch([
        rawDb
          .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?)")
          .bind(
            SETTING_KEYS.MODULES_STATES,
            SETTING_KEYS.PLUGIN_CONFIGS,
            SETTING_KEYS.THEME_ACTIVE,
          ),
        rawDb.prepare("SELECT name FROM d1_migrations ORDER BY id ASC"),
        rawDb.prepare("SELECT plugin_id, table_name FROM plugin_tables ORDER BY table_name ASC"),
        rawDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC"),
        rawDb.prepare("SELECT plugin_id, COUNT(*) AS cnt FROM plugin_kv GROUP BY plugin_id"),
      ]);

      for (const row of (settingsRes?.results ?? []) as Array<{
        key: string;
        value_json: string;
      }>) {
        if (row.key === SETTING_KEYS.MODULES_STATES) {
          const parsed = safeJsonParse<unknown>(row.value_json, {});
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            overrides = parsed as Partial<Record<string, boolean>>;
          }
        } else if (row.key === SETTING_KEYS.PLUGIN_CONFIGS) {
          const parsed = safeJsonParse<unknown>(row.value_json, {});
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            configsMap = parsed as Record<string, Record<string, unknown>>;
          }
        } else if (row.key === SETTING_KEYS.THEME_ACTIVE) {
          activeThemeRaw = row.value_json;
        }
      }

      appliedMigrationNames = ((migRes?.results ?? []) as Array<{ name: string }>).map(
        (r) => r.name,
      );
      registeredTableRows = (tblRes?.results ?? []) as Array<{
        plugin_id: string;
        table_name: string;
      }>;
      sqliteTables = ((masterRes?.results ?? []) as Array<{ name: string }>).map((r) => r.name);
      const kvRows = (kvRes?.results ?? []) as Array<{ plugin_id: string; cnt: number }>;
      pluginKvPluginIds = kvRows.map((r) => r.plugin_id);
      pluginKvCounts = new Map(kvRows.map((r) => [r.plugin_id, Number(r.cnt ?? 0)]));
    } catch {
      const [fbOverrides, fbConfigs, fbMigStatus, fbActiveThemeRow] = await Promise.all([
        readModuleOverrides(rawDb),
        readPluginConfigsMap(rawDb),
        getMigrationStatus(rawDb),
        rawDb
          .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
          .bind(SETTING_KEYS.THEME_ACTIVE)
          .first<{ value_json?: string }>()
          .catch(() => null),
      ]);
      overrides = fbOverrides;
      configsMap = fbConfigs;
      appliedMigrationNames = fbMigStatus.applied;
      activeThemeRaw = fbActiveThemeRow?.value_json;
    }

    const states = resolveModuleStates(overrides, manifests, lockedIds);
    const appliedSet = new Set(appliedMigrationNames);
    const enabledMigrations = await host.getEnabledMigrationsForStatesAsync(states);
    const pendingByPlugin = new Map<string, string[]>();
    for (const mig of enabledMigrations) {
      if (!appliedSet.has(mig.name) && mig.pluginId) {
        const list = pendingByPlugin.get(mig.pluginId);
        if (list) list.push(mig.name);
        else pendingByPlugin.set(mig.pluginId, [mig.name]);
      }
    }
    const snapshot = host.reconciler.snapshot(states);

    const parsedActiveThemeId = activeThemeRaw
      ? safeJsonParse<string>(activeThemeRaw, DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId)
      : DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId;
    const activeThemeId = themes.some((t) => t.id === parsedActiveThemeId)
      ? parsedActiveThemeId
      : (themes[0]?.id ?? DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId);

    const ownedTablesByPlugin = await listAllOwnedPluginTables(
      rawDb,
      snapshot.map((s) => s.id),
      registeredTableRows && sqliteTables
        ? { registeredRows: registeredTableRows, sqliteTables }
        : undefined,
    );

    const serverPlugins: PluginRuntimeInfoDTO[] = await Promise.all(
      snapshot.map(async (item) => {
        const entry = host.entries.get(item.id)!;
        const schema = entry.loadConfigSchema ? await entry.loadConfigSchema() : [];
        const rawCfg = configsMap[item.id] ?? {};
        const ownedTables = ownedTablesByPlugin.get(item.id) ?? [];
        const pendingMigrations = pendingByPlugin.get(item.id) ?? [];

        return {
          id: item.id,
          kind: "plugin",
          name: entry.manifest.name,
          description: entry.manifest.description,
          ...(entry.manifest.i18n ? { i18n: entry.manifest.i18n } : {}),
          version: entry.manifest.version,
          community: Boolean(entry.manifest.community),
          locked: lockedIds.has(item.id),
          enabled: item.enabled,
          state: item.state,
          ...(item.error ? { error: item.error } : {}),
          providedServices: [...item.providedServices],
          requiredServices: [...item.requiredServices],
          optionalServices: [...item.optionalServices],
          ownedTables,
          pendingMigrations,
          configSchema: serializePluginConfigSchema(schema) as unknown[],
          config: maskSecretFields(schema, rawCfg),
        };
      }),
    );

    const existingIds = new Set(serverPlugins.map((p) => p.id));
    const themePlugins: PluginRuntimeInfoDTO[] = themes
      .filter((theme) => !existingIds.has(theme.id))
      .map((theme) => {
        const isActive = theme.id === activeThemeId;
        return {
          id: theme.id,
          kind: "theme",
          name: theme.name,
          description: theme.description,
          ...(theme.i18n ? { i18n: theme.i18n } : {}),
          version: theme.version,
          community: false,
          locked: themes.length <= 1,
          enabled: isActive,
          state: isActive ? "active" : "disabled",
          providedServices: [],
          requiredServices: [],
          optionalServices: [],
          ownedTables: [],
          pendingMigrations: [],
          configSchema: [],
          config: {},
        };
      });

    const plugins: PluginRuntimeInfoDTO[] = [...serverPlugins, ...themePlugins];

    const knownIds = new Set([
      ...host.entries.keys(),
      ...manifests.map((m) => m.id),
      ...themes.map((t) => t.id),
    ]);
    const orphans = await collectOrphanPluginData({
      rawDb,
      knownIds,
      configsMap,
      registeredTableRows,
      sqliteTables,
      pluginKvPluginIds,
      pluginKvCounts,
      appliedMigrationNames,
    });

    return c.json({ plugins, orphans });
  });

  app.put(
    "/:id/config",
    requirePermission("site:manage"),
    validateJson(PluginConfigUpdateSchema, "settings.invalidPayload"),
    async (c) => {
      const id = c.req.param("id");
      const entry = host.entries.get(id);
      if (!entry) {
        throw AppError.raw("NOT_FOUND", 404, `Plugin "${id}" not found`);
      }

      const schema = entry.loadConfigSchema ? await entry.loadConfigSchema() : [];
      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof PluginConfigUpdateSchema>>("json");
      const configsMap = await readPluginConfigsMap(rawDb);
      const previous = configsMap[id] ?? {};
      const merged = mergeSecretConfigUpdate(schema, previous, input.config);

      if (schema.length > 0) {
        const checked = validatePluginConfig(schema, merged);
        if (!checked.ok) {
          throw AppError.raw("VALIDATION_ERROR", 400, checked.issues.join("; "));
        }
        configsMap[id] = checked.value;
      } else {
        configsMap[id] = merged;
      }

      const manifests = moduleManifests ?? host.getAllManifests();
      const manifest = manifests.find((m) => m.id === id);
      const adminOnly = isModuleAdminOnly(id, manifest);
      let cacheEpoch: number;
      if (adminOnly) {
        const nowIso = new Date().toISOString();
        const [, epochRes] = await rawDb.batch([
          rawDb
            .prepare(
              "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, is_public = excluded.is_public, updated_at = excluded.updated_at",
            )
            .bind(SETTING_KEYS.PLUGIN_CONFIGS, JSON.stringify(configsMap), nowIso),
          rawDb
            .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
            .bind(SETTING_KEYS.CACHE_EPOCH),
        ]);
        const rawEpoch = (epochRes?.results?.[0] as { value_json?: string } | undefined)
          ?.value_json;
        const parsedEpoch =
          rawEpoch !== undefined ? Number(safeJsonParse<unknown>(rawEpoch, 1)) : 1;
        cacheEpoch = Number.isFinite(parsedEpoch) && parsedEpoch > 0 ? parsedEpoch : 1;
      } else {
        cacheEpoch = await upsertSiteSettingsWithEpochBump(rawDb, [
          { key: SETTING_KEYS.PLUGIN_CONFIGS, value: configsMap, isPublic: false },
        ]);
      }

      invalidateServerPluginSnapshot(c.env.DB);
      await host.reconcile(c.env, c.get("db"));

      setCacheScope(c, adminOnly ? "none" : "full");
      return c.json({
        ok: true,
        pluginId: id,
        config: maskSecretFields(schema, resolvePluginConfig(schema, configsMap[id])),
        cacheEpoch,
      });
    },
  );

  app.get("/:id/purge-preview", requirePermission("site:manage"), async (c) => {
    const id = c.req.param("id");
    if (!PLUGIN_ID_REGEX.test(id)) {
      throw AppError.raw("VALIDATION_ERROR", 400, "Invalid plugin id");
    }
    return c.json(await getPluginPurgePreview(c.get("rawDb"), id));
  });

  app.delete("/:id/data", requirePermission("site:manage"), async (c) => {
    const id = c.req.param("id");
    if (!PLUGIN_ID_REGEX.test(id)) {
      throw AppError.raw("VALIDATION_ERROR", 400, "Invalid plugin id");
    }
    setCacheScope(c, "none");
    return c.json(await purgePluginDataById(host, c.env, c.get("rawDb"), c.get("db"), id));
  });

  return app;
}
