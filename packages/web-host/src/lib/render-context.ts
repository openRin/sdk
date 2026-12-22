import {
  type BuildInfoDTO,
  type BuiltinNavItemDTO,
  normalizeNavPath,
  type PublicSiteConfig,
  type RinD1Database,
  resolveEffectiveTimeZone,
  SUPPORTED_LOCALES,
} from "@openrin/contracts/lite";
import { parseLockedModuleIds } from "@openrin/core";
import { getCachedPublicTranslator, loadPublicTranslator } from "@openrin/i18n/public";
import { normalizeLocaleTag, resolveLocaleFromPath } from "@openrin/i18n/routing";
import type { RinEnv } from "@openrin/server";
import {
  buildThemeLocaleLinks,
  buildThemeNavItems,
  resolveThemeSettings,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import {
  fetchSiteContextWithConfig,
  getWorkerAppConfig,
  loadActiveThemeFromConfig,
} from "../runtime-config.ts";
import { captureCacheVersion, getFreshWarmSite, setWarmSite } from "./isolate-cache.ts";
import { getSsrPluginHost, type SsrPluginHost } from "./ssr-kernel.ts";

export interface WorkerRenderEnv {
  DB: D1Database;
  RIN_DISABLE_EMBEDDED_ADMIN?: string;
  RIN_FORCE_PLUGINS?: string;
}

export function extractCandidatePath(pathname: string): string {
  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const segments = normalizedPath.split("/").filter(Boolean);
  const firstSegment = segments[0];
  if (firstSegment && normalizeLocaleTag(firstSegment)) {
    const rest = segments.slice(1).join("/");
    return rest ? `/${rest}` : "/";
  }
  return normalizedPath;
}

const LOCKED_IDS_CACHE_MAX = 32;
const lockedIdsByConfig = new WeakMap<readonly string[], Map<string, Set<string>>>();

function getCachedLockedIds(
  rawForcePlugins: string | undefined,
  configForced: readonly string[],
): Set<string> {
  let byRaw = lockedIdsByConfig.get(configForced);
  if (!byRaw) {
    byRaw = new Map();
    lockedIdsByConfig.set(configForced, byRaw);
  }
  const key = rawForcePlugins ?? "";
  let cached = byRaw.get(key);
  if (!cached) {
    cached = parseLockedModuleIds(rawForcePlugins);
    for (let i = 0; i < configForced.length; i++) {
      cached.add(configForced[i]!);
    }
    if (byRaw.size >= LOCKED_IDS_CACHE_MAX) {
      const firstKey = byRaw.keys().next().value;
      if (firstKey !== undefined) byRaw.delete(firstKey);
    }
    byRaw.set(key, cached);
  }
  return cached;
}

export async function resolveEffectiveSite(
  site: PublicSiteConfig,
  workerEnv: Pick<WorkerRenderEnv, "RIN_FORCE_PLUGINS">,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
  reconcileEpoch: number | null = site.cacheEpoch,
): Promise<PublicSiteConfig> {
  const config = getWorkerAppConfig();
  const resolvedModules = { ...site.modules };
  for (let i = 0; i < config.ssrPlugins.length; i++) {
    const mod = config.ssrPlugins[i]!;
    if (resolvedModules[mod.id] === undefined) {
      resolvedModules[mod.id] = mod.defaultEnabled ?? true;
    }
  }
  const lockedIds = getCachedLockedIds(workerEnv.RIN_FORCE_PLUGINS, config.forcedModuleIds);
  for (const id of lockedIds) {
    resolvedModules[id] = true;
  }
  const reconcileResult = ssrHost.reconcile(resolvedModules, reconcileEpoch);
  if (reconcileResult !== false) {
    await reconcileResult;
  }
  return { ...site, modules: resolvedModules };
}

const COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;
const DEV_VERSION_REGEX = /(?:^|[-.])dev(?:$|[.-])/i;

export function formatPublicAppVersion(buildInfo?: BuildInfoDTO): string | undefined {
  const base = (buildInfo?.appVersion ?? buildInfo?.sdkVersion)?.trim();
  if (!base) return undefined;

  const isDev =
    DEV_VERSION_REGEX.test(base) || buildInfo?.releaseChannel?.trim().toLowerCase() === "dev";
  const rawSha = buildInfo?.commitSha?.trim();
  if (!isDev || !rawSha || !COMMIT_SHA_REGEX.test(rawSha)) {
    return base;
  }

  const shortSha = rawSha.slice(0, 7).toLowerCase();
  if (base.toLowerCase().includes(shortSha)) {
    return base;
  }
  return `${base}+${shortSha}`;
}

export async function resolveBuiltinNavItems(
  site: PublicSiteConfig,
  workerEnv: Pick<WorkerRenderEnv, "RIN_FORCE_PLUGINS" | "RIN_DISABLE_EMBEDDED_ADMIN">,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
): Promise<BuiltinNavItemDTO[]> {
  const effectiveSite = await resolveEffectiveSite(site, workerEnv, ssrHost);
  const config = getWorkerAppConfig();
  const embeddedAdminEnabled =
    config.hasAdmin !== false && workerEnv.RIN_DISABLE_EMBEDDED_ADMIN !== "true";
  const appVersion = formatPublicAppVersion(config.buildInfo);
  const translators = await Promise.all(
    SUPPORTED_LOCALES.map(async (locale) => {
      const t = getCachedPublicTranslator(locale) ?? (await loadPublicTranslator(locale));
      return [locale, t] as const;
    }),
  );

  const orderedTargets: string[] = [];
  const byTarget = new Map<string, BuiltinNavItemDTO>();

  for (const [locale, t] of translators) {
    const minimalViewModel: ThemeSiteViewModel = {
      siteName: effectiveSite.siteName,
      siteDescription: effectiveSite.siteDescription,
      siteAvatar: effectiveSite.siteAvatar,
      siteAvatarVariants: effectiveSite.siteAvatarVariants,
      siteFavicon: effectiveSite.siteFavicon ?? "",
      siteFaviconVariants: effectiveSite.siteFaviconVariants,
      footerHtml: effectiveSite.footerHtml ?? "",
      blurhashEnabled: effectiveSite.blurhashEnabled ?? true,
      turnstileSiteKey: effectiveSite.turnstileSiteKey ?? "",
      initialized: effectiveSite.initialized,
      embeddedAdminEnabled,
      appVersion,
      locale,
      defaultLocale: effectiveSite.i18n.defaultLocale,
      enabledLocales: effectiveSite.i18n.enabledLocales,
      timezone: resolveEffectiveTimeZone(
        effectiveSite.i18n.timezone,
        effectiveSite.i18n.defaultLocale ?? locale,
      ),
      localeLinks: [],
      navItems: [],
      modules: effectiveSite.modules,
      themeSettings: effectiveSite.themeSettings,
      publicSettings: effectiveSite.publicSettings,
      t,
    };

    for (const item of ssrHost.getNavItems(minimalViewModel)) {
      const cleanPath = normalizeNavPath(item.path);
      const target = item.id ?? cleanPath;
      let dto = byTarget.get(target);
      if (!dto) {
        dto = {
          target,
          path: cleanPath,
          labels: {},
          defaultLabel: item.label,
        };
        byTarget.set(target, dto);
        orderedTargets.push(target);
      }
      dto.labels[locale] = item.label;
      if (locale === effectiveSite.i18n.defaultLocale) {
        dto.defaultLabel = item.label;
      }
    }
  }

  return orderedTargets.map((target) => byTarget.get(target)!);
}

export async function resolveProseEmbedsHtml(
  env: RinEnv,
  db: RinD1Database,
  html: string,
  options: { readonly entry?: Record<string, unknown>; readonly locale: string },
  ssrHost: SsrPluginHost = getSsrPluginHost(),
): Promise<string> {
  if (!html?.includes("data-rin-embed=")) return html;
  let site = getFreshWarmSite();
  if (!site) {
    const startVersion = captureCacheVersion();
    site = await fetchSiteContextWithConfig(db as unknown as D1Database);
    setWarmSite(site, startVersion);
  }
  const effectiveSite = await resolveEffectiveSite(
    site,
    env as Pick<WorkerRenderEnv, "RIN_FORCE_PLUGINS">,
    ssrHost,
  );
  const loaded = await ssrHost.loadProseEmbeds(html, {
    db,
    entry: options.entry,
    locale: options.locale,
  });
  return ssrHost.renderProseEmbeds(html, loaded, {
    site: { ...effectiveSite, locale: options.locale } as unknown as Record<string, unknown>,
    model: { entry: options.entry, locale: options.locale },
    renderIsland: () => null,
  });
}

export async function collectPluginMirrorPaths(
  env: RinEnv,
  db: RinD1Database,
  site: PublicSiteConfig,
  options?: { pluginId?: string },
): Promise<string[]> {
  const ssrHost = getSsrPluginHost();
  const effectiveSite = await resolveEffectiveSite(
    site,
    env as Pick<WorkerRenderEnv, "RIN_FORCE_PLUGINS">,
    ssrHost,
  );
  return ssrHost.collectMirrorPaths(
    {
      db,
      site: effectiveSite as unknown as Record<string, unknown>,
      locales: effectiveSite.i18n.enabledLocales,
      defaultLocale: effectiveSite.i18n.defaultLocale,
    },
    options,
  );
}

export async function buildRenderContextFromSite(
  pathname: string,
  site: PublicSiteConfig,
  workerEnv: Pick<WorkerRenderEnv, "RIN_DISABLE_EMBEDDED_ADMIN" | "RIN_FORCE_PLUGINS">,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
  alreadyResolved = false,
) {
  const resolvedLocale = resolveLocaleFromPath(
    pathname,
    site.i18n.enabledLocales,
    site.i18n.defaultLocale,
  );
  const cachedT = getCachedPublicTranslator(resolvedLocale.locale);
  const [theme, t, effectiveSite] = await Promise.all([
    loadActiveThemeFromConfig(site.activeThemeId),
    cachedT ?? loadPublicTranslator(resolvedLocale.locale),
    alreadyResolved ? site : resolveEffectiveSite(site, workerEnv, ssrHost),
  ]);
  const themeSettings = resolveThemeSettings(theme.settingsSchema, effectiveSite.themeSettings);
  const config = getWorkerAppConfig();
  const embeddedAdminEnabled =
    config.hasAdmin !== false && workerEnv.RIN_DISABLE_EMBEDDED_ADMIN !== "true";
  const appVersion = formatPublicAppVersion(config.buildInfo);

  const baseViewModel: ThemeSiteViewModel = {
    siteName: effectiveSite.siteName,
    siteDescription: effectiveSite.siteDescription,
    siteAvatar: effectiveSite.siteAvatar,
    siteAvatarVariants: effectiveSite.siteAvatarVariants,
    siteFavicon: effectiveSite.siteFavicon ?? "",
    siteFaviconVariants: effectiveSite.siteFaviconVariants,
    footerHtml: effectiveSite.footerHtml ?? "",
    blurhashEnabled: effectiveSite.blurhashEnabled ?? true,
    turnstileSiteKey: effectiveSite.turnstileSiteKey ?? "",
    initialized: effectiveSite.initialized,
    embeddedAdminEnabled,
    appVersion,
    locale: resolvedLocale.locale,
    defaultLocale: effectiveSite.i18n.defaultLocale,
    enabledLocales: effectiveSite.i18n.enabledLocales,
    timezone: resolveEffectiveTimeZone(
      effectiveSite.i18n.timezone,
      effectiveSite.i18n.defaultLocale ?? resolvedLocale.locale,
    ),
    localeLinks: buildThemeLocaleLinks(
      effectiveSite,
      resolvedLocale.locale,
      resolvedLocale.strippedPath,
    ),
    navItems: [],
    modules: effectiveSite.modules,
    themeSettings,
    publicSettings: effectiveSite.publicSettings,
    t,
  };

  const pluginNavItems = ssrHost.getNavItems(baseViewModel);
  const siteViewModel: ThemeSiteViewModel = {
    ...baseViewModel,
    navItems: buildThemeNavItems(
      effectiveSite,
      resolvedLocale.locale,
      resolvedLocale.strippedPath,
      t,
      pluginNavItems,
    ),
  };

  return {
    site: effectiveSite,
    theme,
    siteViewModel,
    resolvedLocale,
  };
}

export function applyPublicPageHeaders(
  headers: Headers,
  initialized: boolean,
  cacheEpoch: number,
  bypassBrowserCache = false,
) {
  if (!initialized) {
    headers.set("Cache-Control", "no-store");
    return;
  }

  headers.set(
    "Cache-Control",
    bypassBrowserCache ? "private, no-cache, must-revalidate" : "no-cache",
  );
  headers.set("ETag", `W/"rin-e${cacheEpoch}"`);
  headers.set("X-Rin-Cache-Epoch", String(cacheEpoch));
}
