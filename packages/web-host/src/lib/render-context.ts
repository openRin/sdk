import {
  type BuiltinNavItemDTO,
  normalizeNavPath,
  type PublicSiteConfig,
  SUPPORTED_LOCALES,
} from "@openrin/contracts/lite";
import { parseLockedModuleIds } from "@openrin/core";
import { loadPublicTranslator } from "@openrin/i18n/public";
import { normalizeLocaleTag, resolveLocaleFromPath } from "@openrin/i18n/routing";
import {
  buildThemeLocaleLinks,
  buildThemeNavItems,
  resolveThemeSettings,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import { getWorkerAppConfig, loadActiveThemeFromConfig } from "../runtime-config.ts";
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

export async function resolveEffectiveSite(
  site: PublicSiteConfig,
  workerEnv: Pick<WorkerRenderEnv, "RIN_FORCE_PLUGINS">,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
): Promise<PublicSiteConfig> {
  const config = getWorkerAppConfig();
  const resolvedModules = { ...site.modules };
  for (const mod of config.ssrPlugins) {
    if (resolvedModules[mod.id] === undefined) {
      resolvedModules[mod.id] = mod.defaultEnabled ?? true;
    }
  }
  const lockedIds = parseLockedModuleIds(workerEnv.RIN_FORCE_PLUGINS);
  for (const id of config.forcedModuleIds) {
    lockedIds.add(id);
  }
  for (const id of lockedIds) {
    resolvedModules[id] = true;
  }
  await ssrHost.reconcile(resolvedModules, site.cacheEpoch);
  return { ...site, modules: resolvedModules };
}

export async function resolveBuiltinNavItems(
  site: PublicSiteConfig,
  workerEnv: Pick<WorkerRenderEnv, "RIN_FORCE_PLUGINS" | "RIN_DISABLE_EMBEDDED_ADMIN">,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
): Promise<BuiltinNavItemDTO[]> {
  const effectiveSite = await resolveEffectiveSite(site, workerEnv, ssrHost);
  const embeddedAdminEnabled = workerEnv.RIN_DISABLE_EMBEDDED_ADMIN !== "true";
  const config = getWorkerAppConfig();
  const appVersion = config.buildInfo?.appVersion ?? config.buildInfo?.sdkVersion;
  const translators = await Promise.all(
    SUPPORTED_LOCALES.map(async (locale) => [locale, await loadPublicTranslator(locale)] as const),
  );

  const orderedTargets: string[] = [];
  const byTarget = new Map<string, BuiltinNavItemDTO>();

  for (const [locale, t] of translators) {
    const minimalViewModel: ThemeSiteViewModel = {
      siteName: effectiveSite.siteName,
      siteDescription: effectiveSite.siteDescription,
      siteAvatar: effectiveSite.siteAvatar,
      siteFavicon: effectiveSite.siteFavicon ?? "",
      footerHtml: effectiveSite.footerHtml ?? "",
      turnstileSiteKey: effectiveSite.turnstileSiteKey ?? "",
      initialized: effectiveSite.initialized,
      embeddedAdminEnabled,
      appVersion,
      locale,
      defaultLocale: effectiveSite.i18n.defaultLocale,
      enabledLocales: effectiveSite.i18n.enabledLocales,
      localeLinks: [],
      navItems: [],
      modules: effectiveSite.modules,
      themeSettings: effectiveSite.themeSettings,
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
  const [theme, t, effectiveSite] = await Promise.all([
    Promise.resolve(loadActiveThemeFromConfig(site.activeThemeId)),
    loadPublicTranslator(resolvedLocale.locale),
    alreadyResolved ? Promise.resolve(site) : resolveEffectiveSite(site, workerEnv, ssrHost),
  ]);
  const themeSettings = resolveThemeSettings(theme.settingsSchema, effectiveSite.themeSettings);
  const embeddedAdminEnabled = workerEnv.RIN_DISABLE_EMBEDDED_ADMIN !== "true";
  const config = getWorkerAppConfig();
  const appVersion = config.buildInfo?.appVersion ?? config.buildInfo?.sdkVersion;

  const baseViewModel: ThemeSiteViewModel = {
    siteName: effectiveSite.siteName,
    siteDescription: effectiveSite.siteDescription,
    siteAvatar: effectiveSite.siteAvatar,
    siteFavicon: effectiveSite.siteFavicon ?? "",
    footerHtml: effectiveSite.footerHtml ?? "",
    turnstileSiteKey: effectiveSite.turnstileSiteKey ?? "",
    initialized: effectiveSite.initialized,
    embeddedAdminEnabled,
    appVersion,
    locale: resolvedLocale.locale,
    defaultLocale: effectiveSite.i18n.defaultLocale,
    enabledLocales: effectiveSite.i18n.enabledLocales,
    localeLinks: buildThemeLocaleLinks(
      effectiveSite,
      resolvedLocale.locale,
      resolvedLocale.strippedPath,
    ),
    navItems: [],
    modules: effectiveSite.modules,
    themeSettings,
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
