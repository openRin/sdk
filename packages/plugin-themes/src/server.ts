import { type InferOutput, type ThemeMetadata, UpdateThemeSchema } from "@openrin/contracts";
import {
  isStoredJsonUnchanged,
  SETTING_KEYS,
  type SiteSettingBatchEntry,
  upsertSiteSettingsWithEpochBump,
} from "@openrin/core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { Router, type ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { safeJsonParse } from "@openrin/server/utils";
import { resolveThemeSettings } from "@openrin/theme-sdk";

export function createAdminThemeRoutes(getThemes: () => readonly ThemeMetadata[]) {
  const app = new Router<ServerEnv>();

  app.patch(
    "/",
    requirePermission("site:manage"),
    validateJson(UpdateThemeSchema, "settings.invalidThemePayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const runTimed = <T>(name: string, fn: () => Promise<T>, desc?: string) =>
        timing ? timing.time(name, fn, desc) : fn();
      const input = c.req.valid<InferOutput<typeof UpdateThemeSchema>>("json");
      const themes = getThemes();
      const matched = themes.find((t) => t.id === input.activeThemeId);
      if (!matched) {
        throw new AppError("NOT_FOUND", 404, "settings.themeNotRegistered", {
          params: { themeId: input.activeThemeId },
        });
      }

      const sanitized = resolveThemeSettings(matched.settingsSchema, input.themeSettings);
      const themeSettingsKey = `${SETTING_KEYS.THEME_SETTINGS_PREFIX}${matched.id}`;
      const existingRows = await runTimed("theme_read", async () => {
        const res = await rawDb
          .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?)")
          .bind(SETTING_KEYS.THEME_ACTIVE, themeSettingsKey, SETTING_KEYS.CACHE_EPOCH)
          .all<{ key: string; value_json: string }>();
        return res.results ?? [];
      });

      const prevByKey = new Map<string, string>();
      for (const row of existingRows) {
        prevByKey.set(row.key, row.value_json);
      }

      const entries: SiteSettingBatchEntry[] = [];
      if (!isStoredJsonUnchanged(prevByKey.get(SETTING_KEYS.THEME_ACTIVE), matched.id)) {
        entries.push({ key: SETTING_KEYS.THEME_ACTIVE, value: matched.id, isPublic: true });
      }
      if (!isStoredJsonUnchanged(prevByKey.get(themeSettingsKey), sanitized)) {
        entries.push({ key: themeSettingsKey, value: sanitized, isPublic: true });
      }

      const prevEpochRaw = prevByKey.get(SETTING_KEYS.CACHE_EPOCH);
      const prevEpochParsed =
        prevEpochRaw !== undefined ? Number(safeJsonParse<unknown>(prevEpochRaw, 1)) : 1;
      const currentEpoch =
        Number.isFinite(prevEpochParsed) && prevEpochParsed > 0 ? prevEpochParsed : 1;

      if (entries.length === 0) {
        setCacheScope(c, "none");
        return c.json({
          ok: true,
          activeThemeId: matched.id,
          themeSettings: sanitized,
          cacheEpoch: currentEpoch,
        });
      }

      const cacheEpoch = await runTimed(
        "theme_write",
        () => upsertSiteSettingsWithEpochBump(rawDb, entries),
        `${entries.length} keys`,
      );
      setCacheScope(c, "full");

      return c.json({
        ok: true,
        activeThemeId: matched.id,
        themeSettings: sanitized,
        cacheEpoch,
      });
    },
  );

  return app;
}

export const themesServerPlugin = defineServerPlugin({
  id: "themes",
  name: "Themes & Appearance",
  description: "Theme switcher, appearance settings, and dashboard theme summary",
  defaultEnabled: true,
  inject: { required: ["router"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/theme", () =>
        Promise.resolve(
          createAdminThemeRoutes(
            () => (ctx.service("themes") as readonly ThemeMetadata[] | undefined) ?? [],
          ),
        ),
      ),
    );
  },
});

export default themesServerPlugin;
