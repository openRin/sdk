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
import { setCacheScope } from "../middleware/cache-scope.ts";
import { invalidateMetaSettingCaches } from "./meta.ts";

export const ADMIN_ONLY_MODULE_IDS: ReadonlySet<string> = new Set([
  "admin-console",
  "auth",
  "modules",
  "media",
  "r2-mirror",
  "ai-summary",
  "importer",
  "analytics-insights",
  "notifications",
  "oauth-oidc",
  "mcp",
  "mailbox",
  "db-migrator",
  "demo-mode",
]);

export function createAdminSystemRoutes(
  _themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
  staticLockedIds: readonly string[] = [],
  host?: ServerPluginHost,
) {
  const app = new Router<ServerEnv>();
  const knownModuleIds = new Set([...moduleManifests.map((m) => m.id), ...staticLockedIds]);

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

      const prevRow = await rawDb
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.MODULES_STATES)
        .first<{ value_json?: string }>();
      const prevResolved = resolveBundledModuleStates(
        safeJsonParse<Record<string, boolean>>(prevRow?.value_json, {}),
        moduleManifests,
        lockedIds,
      );

      const nowIso = new Date().toISOString();
      const forcedPatch: Record<string, boolean> = { ...input.modules };
      for (const id of lockedIds) {
        forcedPatch[id] = true;
      }
      const defaultMerged = resolveBundledModuleStates(forcedPatch, moduleManifests, lockedIds);
      const patchJson = JSON.stringify(forcedPatch);
      const batchResults = await timing.time("modules_write", () =>
        rawDb.batch([
          rawDb
            .prepare(
              "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_patch(COALESCE(site_settings.value_json, '{}'), ?), is_public = 1, updated_at = excluded.updated_at RETURNING value_json",
            )
            .bind(SETTING_KEYS.MODULES_STATES, JSON.stringify(defaultMerged), nowIso, patchJson),
          prepareCacheEpochBumpStatement(rawDb, nowIso),
        ]),
      );

      const rawValue = (batchResults[0]?.results?.[0] as { value_json?: string } | undefined)
        ?.value_json;
      const merged = resolveBundledModuleStates(
        safeJsonParse<Record<string, boolean>>(rawValue, defaultMerged),
        moduleManifests,
        lockedIds,
      );
      const cacheEpoch = parseCacheEpochFromBatchResult(batchResults[1]);
      invalidateServerPluginSnapshot(c.env.DB);
      if (host) {
        const enabledMigrations = await host.getEnabledMigrationsForStatesAsync(merged);
        if (enabledMigrations.length > 0) {
          const { applyPendingMigrations } = await import("@openrin/db/migrations");
          await applyPendingMigrations(rawDb, enabledMigrations);
        }
        await host.reconcile(c.env, c.get("db"));
      }
      const changedIds = Object.keys(merged).filter((id) => merged[id] !== prevResolved[id]);
      const cacheScope =
        changedIds.length === 0 || changedIds.every((id) => ADMIN_ONLY_MODULE_IDS.has(id))
          ? "none"
          : "full";
      setCacheScope(c, cacheScope);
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
