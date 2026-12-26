import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type InferOutput,
  type ThemeMetadata,
  UpdateModulesSchema,
} from "@openrin/contracts";
import {
  parseCacheEpochFromBatchResult,
  parseLockedModuleIds,
  prepareCacheEpochBumpStatement,
  resolveBundledModuleStates,
  SETTING_KEYS,
} from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import { invalidateServerPluginSnapshot, type ServerPluginHost } from "../host/plugin-host.ts";
import { Router } from "../host/router.ts";
import { AppError, validateJson } from "../infra/errors.ts";
import { safeJsonParse } from "../infra/utils.ts";
import { requirePermission } from "../middleware/auth.ts";
import { createAdminBootstrapHandler } from "./admin-bootstrap.ts";
import { invalidateMetaSettingCaches } from "./meta.ts";

export function isModuleAdminOnly(_id: string, manifest?: FeatureManifest): boolean {
  return manifest?.affectsPublicSite === false;
}

export function createAdminSystemRoutes(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
  staticLockedIds: readonly string[] = [],
  host?: ServerPluginHost,
) {
  const app = new Router<ServerEnv>();
  const manifestById = new Map(moduleManifests.map((m) => [m.id, m]));
  const knownModuleIds = new Set([...manifestById.keys(), ...staticLockedIds]);

  app.get(
    "/bootstrap",
    createAdminBootstrapHandler(themes, moduleManifests, staticLockedIds, host),
  );

  app.patch(
    "/modules",
    requirePermission("modules:manage"),
    validateJson(UpdateModulesSchema, "settings.invalidModulesPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateModulesSchema>>("json");

      const lockedIds = parseLockedModuleIds(
        c.env.RIN_FORCE_PLUGINS,
        moduleManifests,
        staticLockedIds,
      );
      for (const [id, enabled] of Object.entries(input.modules)) {
        if (!knownModuleIds.has(id)) {
          throw new AppError("BAD_REQUEST", 400, "settings.unknownModule", {
            params: { id },
          });
        }
        if (!enabled && lockedIds.has(id)) {
          throw new AppError("FORBIDDEN", 403, "settings.moduleLocked", {
            params: { id },
          });
        }
      }

      const prevRes = await rawDb
        .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
        .bind(SETTING_KEYS.MODULES_STATES, SETTING_KEYS.PLUGIN_CONFIGS)
        .all<{ key: string; value_json: string }>();
      let rawPrevStates: string | undefined;
      let rawPrevConfigs: string | undefined;
      for (const row of prevRes.results ?? []) {
        if (row.key === SETTING_KEYS.MODULES_STATES) rawPrevStates = row.value_json;
        else if (row.key === SETTING_KEYS.PLUGIN_CONFIGS) rawPrevConfigs = row.value_json;
      }
      const prevResolved = resolveBundledModuleStates(
        safeJsonParse<Record<string, boolean>>(rawPrevStates, {}),
        moduleManifests,
        lockedIds,
      );

      const prevOverrides = safeJsonParse<Record<string, boolean>>(rawPrevStates, {});
      const nowIso = new Date().toISOString();
      const forcedPatch: Record<string, boolean> = { ...input.modules };
      for (const id of lockedIds) {
        forcedPatch[id] = true;
      }
      const defaultMerged = resolveBundledModuleStates(forcedPatch, moduleManifests, lockedIds);
      const nextResolved = resolveBundledModuleStates(
        { ...prevOverrides, ...forcedPatch },
        moduleManifests,
        lockedIds,
      );
      let shouldBumpEpoch = false;
      for (const id of new Set([...Object.keys(prevResolved), ...Object.keys(nextResolved)])) {
        if (!isModuleAdminOnly(id, manifestById.get(id)) && nextResolved[id] !== prevResolved[id]) {
          shouldBumpEpoch = true;
          break;
        }
      }
      const patchJson = JSON.stringify(forcedPatch);
      const epochStmt = shouldBumpEpoch
        ? prepareCacheEpochBumpStatement(rawDb, nowIso)
        : rawDb
            .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
            .bind(SETTING_KEYS.CACHE_EPOCH);
      const batchResults = await timing.time("modules_write", () =>
        rawDb.batch([
          rawDb
            .prepare(
              "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_patch(COALESCE(site_settings.value_json, '{}'), ?), is_public = 1, updated_at = excluded.updated_at RETURNING value_json",
            )
            .bind(SETTING_KEYS.MODULES_STATES, JSON.stringify(defaultMerged), nowIso, patchJson),
          epochStmt,
        ]),
      );

      const rawValue = (batchResults[0]?.results?.[0] as { value_json?: string } | undefined)
        ?.value_json;
      const merged = resolveBundledModuleStates(
        safeJsonParse<Record<string, boolean>>(rawValue, defaultMerged),
        moduleManifests,
        lockedIds,
      );
      const cacheEpoch = shouldBumpEpoch
        ? parseCacheEpochFromBatchResult(batchResults[1])
        : (() => {
            const rawEpoch = (batchResults[1]?.results?.[0] as { value_json?: string } | undefined)
              ?.value_json;
            const parsedEpoch =
              rawEpoch !== undefined ? Number(safeJsonParse<unknown>(rawEpoch, 1)) : 1;
            return Number.isFinite(parsedEpoch) && parsedEpoch > 0 ? parsedEpoch : 1;
          })();
      const newlyEnabledIds = Object.keys(merged).filter((id) => merged[id] && !prevResolved[id]);
      invalidateServerPluginSnapshot(c.env.DB);
      if (host) {
        if (newlyEnabledIds.length > 0) {
          const newlyEnabledSet = new Set(newlyEnabledIds);
          const enabledMigrations = await host.getEnabledMigrationsForStatesAsync(
            Object.fromEntries(newlyEnabledIds.map((id) => [id, true])),
          );
          const targetedMigrations = enabledMigrations.filter(
            (m) => m.pluginId && newlyEnabledSet.has(m.pluginId),
          );
          if (targetedMigrations.length > 0) {
            const { applyPendingMigrations } = await import("@openrin/db/migrations");
            await applyPendingMigrations(rawDb, targetedMigrations);
          }
        }
        const nextSettings = new Map<string, string>();
        nextSettings.set(SETTING_KEYS.MODULES_STATES, JSON.stringify(merged));
        if (rawPrevConfigs !== undefined) {
          nextSettings.set(SETTING_KEYS.PLUGIN_CONFIGS, rawPrevConfigs);
        }
        nextSettings.set(SETTING_KEYS.CACHE_EPOCH, JSON.stringify(cacheEpoch));
        host.primeSnapshotFromSettingsMap(c.env, c.get("db"), nextSettings);
        await host.reconcile(c.env, c.get("db"));
      }
      return c.json({ ok: true, modules: merged, cacheEpoch });
    },
  );

  app.get("/migrations", requirePermission("site:manage"), async (c) => {
    const { getMigrationStatus } = await import("@openrin/db/migrations");
    const rawDb = c.get("rawDb");
    const enabledMigrations = host ? await host.getEnabledMigrations(c.env, rawDb) : [];
    const status = await getMigrationStatus(rawDb, enabledMigrations);
    return c.json(status);
  });

  app.post("/migrations/apply", requirePermission("site:manage"), async (c) => {
    const { applyPendingMigrations } = await import("@openrin/db/migrations");
    const rawDb = c.get("rawDb");
    const enabledMigrations = host ? await host.getEnabledMigrations(c.env, rawDb) : [];
    const result = await applyPendingMigrations(rawDb, enabledMigrations);
    invalidateServerPluginSnapshot(c.env.DB);
    invalidateMetaSettingCaches(c.env.DB);
    return c.json(result);
  });

  return app;
}
