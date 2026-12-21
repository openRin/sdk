import {
  type I18nSettings,
  resolveEffectiveTimeZone,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import { DEFAULT_I18N_SETTINGS, isMissingTableError, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { safeJsonParse } from "@openrin/server/utils";
import { resolveEffectiveSiteOrigin } from "./linkify.ts";

export interface SiteNotificationMeta {
  siteName: string;
  siteOrigin: string;
  locale: SupportedLocale;
  timezone: string;
}

export function parseSiteMetaRows(
  rows: ReadonlyArray<{ key: string; value_json: string }>,
  env: RinEnv,
  siteOriginOverride?: string,
): SiteNotificationMeta {
  let siteName = "Rin";
  let locale: SupportedLocale = DEFAULT_I18N_SETTINGS.defaultLocale;
  let rawTimezone: string | undefined;

  for (const row of rows) {
    if (row.key === SETTING_KEYS.SITE_NAME) {
      const parsed = safeJsonParse<unknown>(row.value_json, "");
      if (typeof parsed === "string" && parsed.trim()) {
        siteName = parsed.trim();
      }
    } else if (row.key === SETTING_KEYS.I18N_CONFIG) {
      const parsed = safeJsonParse<Partial<I18nSettings>>(row.value_json, {});
      if (
        typeof parsed.defaultLocale === "string" &&
        (SUPPORTED_LOCALES as readonly string[]).includes(parsed.defaultLocale)
      ) {
        locale = parsed.defaultLocale as SupportedLocale;
      }
      if (typeof parsed.timezone === "string" && parsed.timezone.trim()) {
        rawTimezone = parsed.timezone.trim();
      }
    }
  }

  const siteOrigin = resolveEffectiveSiteOrigin(siteOriginOverride, env.SITE_ORIGIN);
  const timezone = resolveEffectiveTimeZone(rawTimezone, locale);
  return { siteName, siteOrigin, locale, timezone };
}

export async function readSiteMeta(
  db: D1Database,
  env: RinEnv,
  siteOriginOverride?: string,
): Promise<SiteNotificationMeta> {
  let rows: Array<{ key: string; value_json: string }> = [];
  try {
    const res = await db
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
      .bind(SETTING_KEYS.SITE_NAME, SETTING_KEYS.I18N_CONFIG)
      .all<{ key: string; value_json: string }>();
    rows = res.results ?? [];
  } catch (err) {
    if (!isMissingTableError(err)) {
      console.error("[notifications] failed to read site meta:", err);
    }
  }

  return parseSiteMetaRows(rows, env, siteOriginOverride);
}
