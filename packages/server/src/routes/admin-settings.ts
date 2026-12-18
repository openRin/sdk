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
import type { RinEnv, ServerEnv } from "../env.ts";
import type { ServerPluginHost } from "../host/plugin-host.ts";
import { Router } from "../host/router.ts";
import { AppError, validateJson } from "../infra/errors.ts";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "../infra/settings-store.ts";
import { safeJsonParse } from "../infra/utils.ts";
import { requirePermission } from "../middleware/auth.ts";
import { setCacheScope } from "../middleware/cache-scope.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import { normalizeHttpUrl } from "../storage/headers.ts";
import { buildChangedSettingsInput } from "./admin-settings-diff.ts";
import {
  buildAdminSettingsResponse,
  collectSettingsSections,
  collectSiteSettingsPatch,
  type RawSettingRow,
} from "./admin-settings-helpers.ts";
import { invalidateMetaSettingCaches } from "./meta.ts";

const SITE_WIDE_SETTINGS_SECTIONS = new Set(["r2Cache", "turnstile"]);

export function resolveSettingsCacheScope(
  input: InferOutput<typeof UpdateSiteSettingsSchema>,
): "full" | "friends" | "none" {
  const hasSiteWideField =
    input.siteName !== undefined ||
    input.siteDescription !== undefined ||
    input.siteAvatar !== undefined ||
    input.siteFavicon !== undefined ||
    input.siteFooter !== undefined ||
    input.siteHead !== undefined ||
    input.pageSize !== undefined ||
    input.i18n !== undefined ||
    input.navigation !== undefined;
  const sections = input.sections ?? {};
  const sectionKeys = Object.keys(sections);
  if (hasSiteWideField || sectionKeys.some((key) => SITE_WIDE_SETTINGS_SECTIONS.has(key))) {
    return "full";
  }
  if (
    sectionKeys.length === 1 &&
    sectionKeys[0] === "friends" &&
    sections.friends &&
    Object.hasOwn(sections.friends, "noticeMd")
  ) {
    return "friends";
  }
  return "none";
}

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
    if (c.req.header("If-None-Match") === etag) {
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

      const { updates, preserveSecrets, touchedSections, sectionKeys } =
        await collectSiteSettingsPatch({
          input,
          env: c.env,
          reqUrl: c.req.url,
          host,
        });

      const keysToRead = new Set<string>();
      for (const entry of updates) keysToRead.add(entry.key);
      for (const entry of preserveSecrets) keysToRead.add(entry.key);
      if (input.sections?.storage !== undefined) {
        keysToRead.add(SETTING_KEYS.STORAGE_S3);
      }

      const prevByKey = new Map<string, string>();
      if (keysToRead.size > 0) {
        const keyList = [...keysToRead];
        const placeholders = keyList.map(() => "?").join(", ");
        const res = await rawDb
          .prepare(`SELECT key, value_json FROM site_settings WHERE key IN (${placeholders})`)
          .bind(...keyList)
          .all<{ key: string; value_json: string }>();
        for (const row of res.results ?? []) {
          prevByKey.set(row.key, row.value_json);
        }
      }

      let prevAccessHost: string | undefined;
      if (input.sections?.storage !== undefined) {
        const prevCfg = safeJsonParse<StoredStorageConfig>(
          prevByKey.get(SETTING_KEYS.STORAGE_S3),
          DEFAULT_STORAGE_S3,
        );
        prevAccessHost = normalizeHttpUrl(prevCfg.s3AccessHost ?? "");
      }

      const cacheEpoch = await timing.time(
        "settings_write",
        async () => {
          const nowIso = new Date().toISOString();
          const stmts = [
            ...updates.map((entry) =>
              rawDb
                .prepare(
                  "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, is_public = excluded.is_public, updated_at = excluded.updated_at",
                )
                .bind(entry.key, JSON.stringify(entry.value), entry.isPublic ? 1 : 0, nowIso),
            ),
            ...preserveSecrets.map((entry) => {
              if (!/^[a-zA-Z0-9_]+$/.test(entry.secretField)) {
                throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
              }
              return rawDb
                .prepare(
                  `INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_set(excluded.value_json, '$.${entry.secretField}', COALESCE(json_extract(site_settings.value_json, '$.${entry.secretField}'), '')), is_public = excluded.is_public, updated_at = excluded.updated_at`,
                )
                .bind(entry.key, JSON.stringify(entry.value), nowIso);
            }),
            prepareCacheEpochBumpStatement(rawDb, nowIso),
          ];
          const results = await rawDb.batch(stmts);
          return parseCacheEpochFromBatchResult(results[results.length - 1]);
        },
        `${updates.length + preserveSecrets.length} keys`,
      );

      if (input.corsOrigins !== undefined) {
        invalidateCorsOriginsCache(c.env.DB);
      }
      if (input.siteFavicon !== undefined) {
        invalidateMetaSettingCaches(c.env.DB);
      }
      for (const sec of touchedSections) {
        try {
          await sec.afterWrite?.({ env: envRecord, db: c.env.DB });
        } catch (err) {
          console.error(`[settings:${sec.id}] afterWrite failed:`, err);
        }
      }

      let mediaUrlRewriteQueued = false;
      if (input.sections?.storage !== undefined) {
        const storageUpdate =
          updates.find((u) => u.key === SETTING_KEYS.STORAGE_S3)?.value ??
          preserveSecrets.find((p) => p.key === SETTING_KEYS.STORAGE_S3)?.value;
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
            mediaUrlRewriteQueued = Boolean(rewriteRes?.queued);
          } catch (err) {
            console.error("[settings:storage] failed to start media URL rewrite job:", err);
          }
        }
      }

      const changedInput = buildChangedSettingsInput({
        input,
        updates,
        preserveSecrets,
        sectionKeys,
        prevByKey,
      });
      setCacheScope(c, resolveSettingsCacheScope(changedInput));
      return c.json({
        ok: true,
        cacheEpoch,
        ...(mediaUrlRewriteQueued ? { mediaUrlRewriteQueued } : {}),
      });
    },
  );

  return app;
}
