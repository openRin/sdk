import {
  type FeatureId,
  type I18nSettings,
  isValidTimeZone,
  type PublicSiteConfig,
  type SiteAvatarVariants,
  type SiteFaviconVariants,
  type SiteNavItemConfig,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type ThemeSettingValues,
} from "@openrin/contracts/lite";
import { resolveModuleStates } from "./features.ts";

export const SETTING_KEYS = {
  SITE_INITIALIZED: "site.initialized",
  SITE_NAME: "site.name",
  SITE_DESCRIPTION: "site.description",
  SITE_AVATAR: "site.avatar",
  SITE_AVATAR_VARIANTS: "site.avatar_variants",
  SITE_FAVICON: "site.favicon",
  SITE_FAVICON_VARIANTS: "site.favicon_variants",
  SITE_FOOTER: "site.footer",
  SITE_HEAD: "site.head",
  SITE_PAGE_SIZE: "site.page_size",
  SITE_BLURHASH_ENABLED: "site.blurhash_enabled",
  SITE_NAVIGATION: "site.navigation",
  ADMIN_MENU: "admin.menu",
  THEME_ACTIVE: "theme.active",
  THEME_SETTINGS_PREFIX: "theme.settings.",
  I18N_CONFIG: "i18n.config",
  MODULES_STATES: "modules.states",
  CACHE_EPOCH: "cache.epoch",
  TASKS_RETENTION: "tasks.retention",
  AUTH_SIGNING_SECRET: "auth.signing_secret",
  ADMIN_CORS_ORIGINS: "admin.cors_origins",
  OAUTH_GITHUB: "oauth.github",
  STORAGE_S3: "storage.s3",
  R2_CACHE_CONFIG: "r2.cache",
  AI_CONFIG: "ai.config",
  WEBHOOK_CONFIG: "webhook.config",
  TURNSTILE_PUBLIC: "turnstile.public",
  TURNSTILE_SECRET: "turnstile.secret",
  PLUGIN_DEPLOY_CONFIG: "plugins.github_app",
  PLUGIN_CONFIGS: "plugins.configs",
} as const;

export const DEFAULT_I18N_SETTINGS: I18nSettings = {
  defaultLocale: "zh-CN",
  enabledLocales: ["zh-CN", "en"],
  showUntranslatedInList: true,
};

export const DEFAULT_PUBLIC_SITE_CONFIG: PublicSiteConfig = {
  initialized: false,
  siteName: "Rin",
  siteDescription: "A fast, modular edge site",
  siteAvatar: "",
  siteAvatarVariants: {},
  siteFavicon: "",
  siteFaviconVariants: {},
  footerHtml: "",
  siteHead: "",
  activeThemeId: "",
  themeSettings: {},
  i18n: DEFAULT_I18N_SETTINGS,
  modules: resolveModuleStates(),
  cacheEpoch: 1,
  pageSize: 10,
  blurhashEnabled: true,
  turnstileSiteKey: "",
};

function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeVariantUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512) return undefined;
  return trimmed;
}

export function normalizeSiteFaviconVariants(raw: unknown): SiteFaviconVariants {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const rec = raw as Record<string, unknown>;
  const out: SiteFaviconVariants = {};
  const sm = normalizeVariantUrl(rec.sm);
  const md = normalizeVariantUrl(rec.md);
  const apple = normalizeVariantUrl(rec.apple);
  if (sm) out.sm = sm;
  if (md) out.md = md;
  if (apple) out.apple = apple;
  return out;
}

export function normalizeSiteAvatarVariants(raw: unknown): SiteAvatarVariants {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const rec = raw as Record<string, unknown>;
  const out: SiteAvatarVariants = {};
  const sm = normalizeVariantUrl(rec.sm);
  const md = normalizeVariantUrl(rec.md);
  if (sm) out.sm = sm;
  if (md) out.md = md;
  return out;
}

export function parseSiteSettingsRows(
  rows: ReadonlyArray<{ key: string; valueJson: string }>,
): PublicSiteConfig {
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.key, row.valueJson);
  }

  const initialized = safeJsonParse<boolean>(map.get(SETTING_KEYS.SITE_INITIALIZED), false);
  const siteName = safeJsonParse<string>(
    map.get(SETTING_KEYS.SITE_NAME),
    DEFAULT_PUBLIC_SITE_CONFIG.siteName,
  );
  const siteDescription = safeJsonParse<string>(
    map.get(SETTING_KEYS.SITE_DESCRIPTION),
    DEFAULT_PUBLIC_SITE_CONFIG.siteDescription,
  );
  const siteAvatar = safeJsonParse<string>(map.get(SETTING_KEYS.SITE_AVATAR), "");
  const siteAvatarVariants = siteAvatar
    ? normalizeSiteAvatarVariants(
        safeJsonParse<unknown>(map.get(SETTING_KEYS.SITE_AVATAR_VARIANTS), {}),
      )
    : {};
  const siteFavicon = safeJsonParse<string>(map.get(SETTING_KEYS.SITE_FAVICON), "");
  const siteFaviconVariants = siteFavicon
    ? normalizeSiteFaviconVariants(
        safeJsonParse<unknown>(map.get(SETTING_KEYS.SITE_FAVICON_VARIANTS), {}),
      )
    : {};
  const activeThemeId = safeJsonParse<string>(
    map.get(SETTING_KEYS.THEME_ACTIVE),
    DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId,
  );
  const pageSizeRaw = safeJsonParse<number>(
    map.get(SETTING_KEYS.SITE_PAGE_SIZE),
    DEFAULT_PUBLIC_SITE_CONFIG.pageSize,
  );
  const blurhashEnabledRaw = safeJsonParse<unknown>(
    map.get(SETTING_KEYS.SITE_BLURHASH_ENABLED),
    DEFAULT_PUBLIC_SITE_CONFIG.blurhashEnabled,
  );
  const blurhashEnabled =
    typeof blurhashEnabledRaw === "boolean"
      ? blurhashEnabledRaw
      : DEFAULT_PUBLIC_SITE_CONFIG.blurhashEnabled;
  const cacheEpochRaw = safeJsonParse<number>(map.get(SETTING_KEYS.CACHE_EPOCH), 1);

  const i18nRaw = safeJsonParse<Partial<I18nSettings>>(map.get(SETTING_KEYS.I18N_CONFIG), {});
  const enabledLocales = Array.isArray(i18nRaw.enabledLocales)
    ? i18nRaw.enabledLocales.filter((loc): loc is SupportedLocale =>
        (SUPPORTED_LOCALES as readonly string[]).includes(loc),
      )
    : DEFAULT_I18N_SETTINGS.enabledLocales;

  const defaultLocale =
    i18nRaw.defaultLocale &&
    (SUPPORTED_LOCALES as readonly string[]).includes(i18nRaw.defaultLocale)
      ? i18nRaw.defaultLocale
      : (enabledLocales[0] ?? DEFAULT_I18N_SETTINGS.defaultLocale);

  const finalEnabled = enabledLocales.includes(defaultLocale)
    ? enabledLocales
    : [defaultLocale, ...enabledLocales];
  const rawTimezone = typeof i18nRaw.timezone === "string" ? i18nRaw.timezone.trim() : "";
  const timezone = rawTimezone && isValidTimeZone(rawTimezone) ? rawTimezone : undefined;

  const moduleOverrides = safeJsonParse<Partial<Record<FeatureId, boolean>>>(
    map.get(SETTING_KEYS.MODULES_STATES),
    {},
  );

  const themeSettings = safeJsonParse<ThemeSettingValues>(
    map.get(`${SETTING_KEYS.THEME_SETTINGS_PREFIX}${activeThemeId}`),
    {},
  );
  const turnstileRaw = safeJsonParse<{ enabled?: boolean; siteKey?: string }>(
    map.get(SETTING_KEYS.TURNSTILE_PUBLIC),
    {},
  );
  const turnstileSiteKey =
    turnstileRaw.enabled && typeof turnstileRaw.siteKey === "string"
      ? turnstileRaw.siteKey.trim()
      : "";
  const siteFooterRaw = safeJsonParse<{ footerMd?: string; footerHtml?: string }>(
    map.get(SETTING_KEYS.SITE_FOOTER),
    {},
  );
  const footerHtml = typeof siteFooterRaw.footerHtml === "string" ? siteFooterRaw.footerHtml : "";
  const siteHeadRaw = safeJsonParse<unknown>(map.get(SETTING_KEYS.SITE_HEAD), "");
  const siteHead = typeof siteHeadRaw === "string" ? siteHeadRaw : "";
  const navigationRaw = safeJsonParse<SiteNavItemConfig[] | null | undefined>(
    map.get(SETTING_KEYS.SITE_NAVIGATION),
    undefined,
  );
  const navigation = Array.isArray(navigationRaw) ? navigationRaw : undefined;

  const builtInKeys = new Set<string>(Object.values(SETTING_KEYS));
  const publicSettings: Record<string, unknown> = {};
  let hasPublicSettings = false;
  for (const row of rows) {
    if (builtInKeys.has(row.key) || row.key.startsWith(SETTING_KEYS.THEME_SETTINGS_PREFIX)) {
      continue;
    }
    const parsed = safeJsonParse<unknown>(row.valueJson, undefined);
    if (parsed !== undefined) {
      publicSettings[row.key] = parsed;
      hasPublicSettings = true;
    }
  }

  return {
    initialized: Boolean(initialized),
    siteName: siteName || DEFAULT_PUBLIC_SITE_CONFIG.siteName,
    siteDescription,
    siteAvatar,
    siteAvatarVariants,
    siteFavicon,
    siteFaviconVariants,
    footerHtml,
    siteHead,
    activeThemeId: activeThemeId || DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId,
    themeSettings,
    i18n: {
      defaultLocale,
      enabledLocales: finalEnabled,
      showUntranslatedInList:
        typeof i18nRaw.showUntranslatedInList === "boolean"
          ? i18nRaw.showUntranslatedInList
          : DEFAULT_I18N_SETTINGS.showUntranslatedInList,
      ...(timezone ? { timezone } : {}),
    },
    modules: resolveModuleStates(moduleOverrides),
    cacheEpoch: Number.isFinite(cacheEpochRaw) && cacheEpochRaw > 0 ? cacheEpochRaw : 1,
    pageSize: Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? pageSizeRaw : 10,
    blurhashEnabled,
    turnstileSiteKey,
    ...(navigation !== undefined ? { navigation } : {}),
    ...(hasPublicSettings ? { publicSettings } : {}),
  };
}
