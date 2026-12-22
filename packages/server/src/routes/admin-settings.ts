import {
  BUILTIN_FEATURE_MANIFESTS,
  type BuiltinNavItemDTO,
  type FeatureManifest,
  type InferOutput,
  type PublicSiteConfig,
  type ThemeMetadata,
  UpdateSiteSettingsSchema,
} from "@openrin/contracts";
import {
  parseCacheEpochFromBatchResult,
  parseSiteSettingsRows,
  prepareCacheEpochBumpStatement,
  SETTING_KEYS,
} from "@openrin/core";
import { resolveMirrorBucket } from "../bindings/cf-bindings.ts";
import type { RinEnv, ServerEnv } from "../env.ts";
import type { ServerPluginHost } from "../host/plugin-host.ts";
import { Router } from "../host/router.ts";
import { AppError, validateJson } from "../infra/errors.ts";
import { lookupAffectedPages, recordSettingDiffTags } from "../infra/input-provenance.ts";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "../infra/settings-store.ts";
import { safeJsonParse } from "../infra/utils.ts";
import { requirePermission } from "../middleware/auth.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import { normalizeHttpUrl } from "../storage/headers.ts";
import { buildChangedSettingsDiff } from "./admin-settings-diff.ts";
import {
  buildAdminSettingsResponse,
  collectSettingsSections,
  collectSiteSettingsPatch,
  type RawSettingRow,
} from "./admin-settings-helpers.ts";
import { invalidateMetaSettingCaches, matchesIfNoneMatch } from "./meta-blob.ts";

export function createAdminSettingsRoutes(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
  staticLockedIds: readonly string[] = [],
  host?: ServerPluginHost,
  getBuiltinNavItems?: (
    site: PublicSiteConfig,
    env: RinEnv,
  ) => Promise<readonly BuiltinNavItemDTO[]> | readonly BuiltinNavItemDTO[],
) {
  const app = new Router<ServerEnv>();
  const bundleSig = `${themes.map((t) => `${t.id}@${t.version}`).join(",")}|${moduleManifests.map((m) => m.id).join(",")}`;

  app.get("/", requirePermission("site:manage"), async (c) => {
    const rawDb = c.get("rawDb");
    const timing = c.get("timing");

    const rows = await timing.time("settings_read", async () => {
      const res = await rawDb
        .prepare("SELECT key, value_json, is_public FROM site_settings")
        .all<RawSettingRow>();
      return res.results ?? [];
    });

    const publicRows: Array<{ key: string; valueJson: string }> = [];
    const byKey = new Map<string, string>();
    for (const row of rows) {
      byKey.set(row.key, row.value_json);
      if (row.is_public) {
        publicRows.push({ key: row.key, valueJson: row.value_json });
      }
    }

    host?.primeSnapshotFromSettingsMap(c.env, rawDb, byKey);
    const site = parseSiteSettingsRows(publicRows);
    const [sectionsList, builtinNavItems] = await Promise.all([
      collectSettingsSections(host),
      Promise.resolve(getBuiltinNavItems?.(site, c.env) ?? []),
    ]);
    const { etag, payload } = buildAdminSettingsResponse({
      env: c.env,
      byKey,
      publicRows,
      site,
      sectionsList,
      builtinNavItems,
      themes,
      moduleManifests,
      staticLockedIds,
      bundleSig,
    });

    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (matchesIfNoneMatch(c.req.header("If-None-Match"), etag)) {
      return c.body(null, 304);
    }
    return c.json(payload);
  });

  app.patch(
    "/",
    requirePermission("site:manage"),
    validateJson(UpdateSiteSettingsSchema, "settings.invalidPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateSiteSettingsSchema>>("json");
      const envRecord = c.env as unknown as Record<string, unknown>;

      const prevByKey = new Map<string, string>();
      if (Object.keys(input).length > 0) {
        const res = await rawDb
          .prepare("SELECT key, value_json FROM site_settings")
          .all<{ key: string; value_json: string }>();
        for (const row of res.results ?? []) {
          prevByKey.set(row.key, row.value_json);
        }
        if (prevByKey.size > 0) {
          host?.primeSnapshotFromSettingsMap(c.env, rawDb, prevByKey);
        }
      }

      const { updates, preserveSecrets, touchedSections, sectionKeys, effectiveSections } =
        await collectSiteSettingsPatch({
          input,
          env: c.env,
          reqUrl: c.req.url,
          host,
          prevByKey,
        });

      const effectiveInput = effectiveSections ? { ...input, sections: effectiveSections } : input;
      let prevAccessHost: string | undefined;
      if (effectiveInput.sections?.storage !== undefined) {
        const prevCfg = safeJsonParse<StoredStorageConfig>(
          prevByKey.get(SETTING_KEYS.STORAGE_S3),
          DEFAULT_STORAGE_S3,
        );
        prevAccessHost = normalizeHttpUrl(prevCfg.s3AccessHost ?? "");
      }

      const { changedInput, hasPublicChanges, changedKeys } = buildChangedSettingsDiff({
        input: effectiveInput,
        updates,
        preserveSecrets,
        sectionKeys,
        prevByKey,
      });
      const changedUpdates = updates.filter((entry) => changedKeys.has(entry.key));
      const changedPreserveSecrets = preserveSecrets.filter((entry) => changedKeys.has(entry.key));
      const tracker = c.get("writeProvenance");
      if (tracker) {
        for (const entry of changedUpdates) {
          recordSettingDiffTags(
            entry.key,
            prevByKey.get(entry.key),
            entry.value,
            entry.isPublic,
            tracker,
          );
        }
        for (const entry of changedPreserveSecrets) {
          recordSettingDiffTags(entry.key, prevByKey.get(entry.key), entry.value, false, tracker);
        }
      }
      const hasAnyChanges =
        changedUpdates.length > 0 ||
        changedPreserveSecrets.length > 0 ||
        Object.keys(changedInput).length > 0;
      const prevEpochRaw = prevByKey.get(SETTING_KEYS.CACHE_EPOCH);
      const prevEpochParsed =
        prevEpochRaw !== undefined ? Number(safeJsonParse<unknown>(prevEpochRaw, 1)) : 1;
      const currentEpoch =
        Number.isFinite(prevEpochParsed) && prevEpochParsed > 0 ? prevEpochParsed : 1;

      let shouldBumpEpoch = hasPublicChanges;
      if (!shouldBumpEpoch && hasAnyChanges && tracker && tracker.mutatedTags.size > 0) {
        const hit = await lookupAffectedPages(
          rawDb,
          [...tracker.mutatedTags],
          1,
          resolveMirrorBucket(c.env)?.bucket,
        );
        shouldBumpEpoch = hit.paths.length > 0 || hit.overflow;
      }
      const cacheEpoch = !hasAnyChanges
        ? currentEpoch
        : await timing.time(
            "settings_write",
            async () => {
              const nowIso = new Date().toISOString();
              const stmts = [
                ...changedUpdates.map((entry) =>
                  rawDb
                    .prepare(
                      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, is_public = excluded.is_public, updated_at = excluded.updated_at",
                    )
                    .bind(entry.key, JSON.stringify(entry.value), entry.isPublic ? 1 : 0, nowIso),
                ),
                ...changedPreserveSecrets.map((entry) => {
                  if (!/^[a-zA-Z0-9_]+$/.test(entry.secretField)) {
                    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
                  }
                  return rawDb
                    .prepare(
                      `INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_set(excluded.value_json, '$.${entry.secretField}', COALESCE(json_extract(site_settings.value_json, '$.${entry.secretField}'), '')), is_public = excluded.is_public, updated_at = excluded.updated_at`,
                    )
                    .bind(entry.key, JSON.stringify(entry.value), nowIso);
                }),
                ...(shouldBumpEpoch ? [prepareCacheEpochBumpStatement(rawDb, nowIso)] : []),
              ];
              if (stmts.length === 0) return currentEpoch;
              const results = await rawDb.batch(stmts);
              return shouldBumpEpoch
                ? parseCacheEpochFromBatchResult(results[results.length - 1])
                : currentEpoch;
            },
            `${changedUpdates.length + changedPreserveSecrets.length} keys`,
          );

      if (changedInput.corsOrigins !== undefined) {
        invalidateCorsOriginsCache(c.env.DB);
      }
      if (
        changedInput.siteFavicon !== undefined ||
        changedInput.siteFaviconVariants !== undefined
      ) {
        invalidateMetaSettingCaches(c.env.DB);
      }
      const responseMeta: Record<string, unknown> = {};
      if (hasAnyChanges) {
        for (const sec of touchedSections) {
          try {
            await sec.afterWrite?.({ env: envRecord, db: c.env.DB });
          } catch (err) {
            console.error(`[settings:${sec.id}] afterWrite failed:`, err);
          }
        }
        const activeHost = c.get("pluginHost") ?? host;
        if (activeHost) {
          try {
            await activeHost.kernel.events.serial("settings:updated", {
              keys: [...changedKeys],
              sections: Object.keys(changedInput.sections ?? {}),
              changedSections: changedInput.sections ?? {},
              updates: changedUpdates,
              preserveSecrets: changedPreserveSecrets,
              prevByKey,
              env: envRecord,
              db: rawDb,
              reqUrl: c.req.url,
              cacheEpoch,
              cacheScope: hasPublicChanges ? "full" : "none",
              responseMeta,
            });
          } catch (err) {
            console.error("[settings] settings:updated hook failed:", err);
          }
        }
      }

      // Deprecated compat fallback until media plugin migrates to `settings:updated`
      if (
        responseMeta.mediaUrlRewriteQueued === undefined &&
        changedInput.sections?.storage !== undefined
      ) {
        const storageUpdate =
          changedUpdates.find((u) => u.key === SETTING_KEYS.STORAGE_S3)?.value ??
          changedPreserveSecrets.find((p) => p.key === SETTING_KEYS.STORAGE_S3)?.value;
        const nextAccessHost = normalizeHttpUrl(
          String((storageUpdate as { s3AccessHost?: unknown } | undefined)?.s3AccessHost ?? ""),
        );
        if (prevAccessHost !== undefined && prevAccessHost !== nextAccessHost) {
          try {
            const rewriteRes = (await c.get("pluginHost")?.kernel.emit.bail(
              "media:start-url-rewrite" as never,
              {
                db: rawDb,
                env: c.env,
                opts: {
                  targetHost: nextAccessHost,
                  oldHosts: prevAccessHost ? [prevAccessHost] : [],
                  siteOrigin: c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin,
                },
              } as never,
            )) as { queued?: boolean } | undefined;
            if (rewriteRes?.queued) {
              responseMeta.mediaUrlRewriteQueued = true;
            }
          } catch (err) {
            console.error("[settings:storage] failed to start media URL rewrite job:", err);
          }
        }
      }

      return c.json({
        ...responseMeta,
        ok: true,
        cacheEpoch,
      });
    },
  );

  return app;
}
