import type { PublicSiteConfig } from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import { resolveLocaleFromPath } from "@openrin/i18n/routing";
import type { SsrExecutionContext } from "@openrin/plugin-kernel/ssr";
import { fetchSiteContextWithConfig } from "../runtime-config.ts";
import {
  captureCacheVersion,
  getFreshWarmSite,
  getStaleWarmSite,
  setWarmSite,
} from "./isolate-cache.ts";
import {
  applyPublicPageHeaders,
  buildRenderContextFromSite,
  resolveEffectiveSite,
  type WorkerRenderEnv,
} from "./render-context.ts";
import { getSsrPluginHost, type MatchedSsrPage, type SsrPluginHost } from "./ssr-kernel.ts";

type Page = { mode: "plugin"; pluginPage: MatchedSsrPage } | { mode: "not_found" };

function areLocalesEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function checkSpeculativeInvariants(
  speculative: PublicSiteConfig,
  fresh: PublicSiteConfig,
  matchedPageMode: string | undefined,
  ssrHost: SsrPluginHost,
): boolean {
  if (speculative.i18n.defaultLocale !== fresh.i18n.defaultLocale) return false;
  if (
    Boolean(speculative.i18n.showUntranslatedInList) !== Boolean(fresh.i18n.showUntranslatedInList)
  ) {
    return false;
  }
  if (!areLocalesEqual(speculative.i18n.enabledLocales, fresh.i18n.enabledLocales)) {
    return false;
  }
  if (
    JSON.stringify(speculative.publicSettings ?? null) !==
    JSON.stringify(fresh.publicSettings ?? null)
  ) {
    return false;
  }
  if (matchedPageMode !== "entry" && (speculative.pageSize ?? 10) !== (fresh.pageSize ?? 10)) {
    return false;
  }
  const ssrIds = ssrHost.reconciler.getRegisteredIds();
  for (let i = 0; i < ssrIds.length; i++) {
    const id = ssrIds[i]!;
    if (
      ssrHost.isModuleEnabled(id, speculative.modules) !==
      ssrHost.isModuleEnabled(id, fresh.modules)
    ) {
      return false;
    }
  }
  return true;
}

async function fetchRawRouteData(
  db: D1Database,
  path: string,
  url: URL,
  preloadedSite: PublicSiteConfig,
  ssrHost: SsrPluginHost,
  locale?: PublicSiteConfig["i18n"]["defaultLocale"],
  execCtx?: SsrExecutionContext,
): Promise<{ site: PublicSiteConfig; page: Page }> {
  const matchedPluginPage = await ssrHost.matchAndLoadPage(
    path,
    url,
    db,
    preloadedSite as unknown as Record<string, unknown>,
    locale,
    execCtx ? { execCtx } : undefined,
  );
  if (matchedPluginPage) {
    return {
      site: (matchedPluginPage.loaded.site as unknown as PublicSiteConfig) ?? preloadedSite,
      page: { mode: "plugin", pluginPage: matchedPluginPage },
    };
  }

  return { site: preloadedSite, page: { mode: "not_found" } };
}

export type LoadedRoute = Awaited<ReturnType<typeof loadRoute>>;

export interface LoadRouteOptions {
  preloadedSite?: PublicSiteConfig;
  traceDeps?: Set<string>;
  execCtx?: SsrExecutionContext;
}

export async function loadRoute(
  url: URL,
  workerEnv: WorkerRenderEnv,
  d1Bookmark?: string,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
  options?: LoadRouteOptions,
) {
  const cacheVer = captureCacheVersion();
  const preloadedSite = options?.preloadedSite;
  const warmSite =
    preloadedSite || d1Bookmark || options?.traceDeps
      ? undefined
      : (getFreshWarmSite() ?? undefined);
  const db =
    d1Bookmark && typeof workerEnv.DB.withSession === "function"
      ? (workerEnv.DB.withSession(d1Bookmark) as unknown as D1Database)
      : workerEnv.DB;

  if (preloadedSite || warmSite) {
    const baseSite = preloadedSite ?? warmSite!;
    const effectiveSite = await resolveEffectiveSite(baseSite, workerEnv, ssrHost);
    const ctx = await buildRenderContextFromSite(
      url.pathname,
      effectiveSite,
      workerEnv,
      ssrHost,
      true,
    );
    const raw = await fetchRawRouteData(
      db,
      ctx.resolvedLocale.strippedPath,
      url,
      ctx.site,
      ssrHost,
      ctx.siteViewModel.locale,
      options?.execCtx,
    );
    return { ...ctx, site: raw.site, ...raw.page, ssrHost };
  }

  // Speculative 1-RTT path for cold or bookmarked requests:
  // Reconcile without committing epoch, pass preloadedSite: undefined + siteHint
  // so SITE_SQL rides inside the matched page's single session.batch().
  const speculativeSite = getStaleWarmSite() ?? DEFAULT_PUBLIC_SITE_CONFIG;
  const speculativeEffective = await resolveEffectiveSite(
    speculativeSite,
    workerEnv,
    ssrHost,
    null,
  );
  const speculativeLocale = resolveLocaleFromPath(
    url.pathname,
    speculativeEffective.i18n.enabledLocales,
    speculativeEffective.i18n.defaultLocale,
  );

  const matchedPluginPage = await ssrHost.matchAndLoadPage(
    speculativeLocale.strippedPath,
    url,
    db,
    undefined,
    speculativeLocale.locale,
    {
      siteHint: speculativeEffective as unknown as Record<string, unknown>,
      execCtx: options?.execCtx,
    },
  );

  if (matchedPluginPage?.loaded.site) {
    const freshRawSite = matchedPluginPage.loaded.site as unknown as PublicSiteConfig;
    setWarmSite(freshRawSite, cacheVer);
    const freshEffective = await resolveEffectiveSite(freshRawSite, workerEnv, ssrHost);
    const ctx = await buildRenderContextFromSite(
      url.pathname,
      freshEffective,
      workerEnv,
      ssrHost,
      true,
    );
    if (
      checkSpeculativeInvariants(
        speculativeEffective,
        freshEffective,
        matchedPluginPage.def.mode,
        ssrHost,
      )
    ) {
      return {
        ...ctx,
        site: freshRawSite,
        mode: "plugin" as const,
        pluginPage: matchedPluginPage,
        ssrHost,
      };
    }

    // Invariant mismatch -> 2-RTT fallback reload with fresh site.
    const raw = await fetchRawRouteData(
      db,
      ctx.resolvedLocale.strippedPath,
      url,
      ctx.site,
      ssrHost,
      ctx.siteViewModel.locale,
      options?.execCtx,
    );
    return { ...ctx, site: raw.site, ...raw.page, ssrHost };
  }

  const freshRawSite = await fetchSiteContextWithConfig(db);
  setWarmSite(freshRawSite, cacheVer);
  const freshEffective = await resolveEffectiveSite(freshRawSite, workerEnv, ssrHost);
  const ctx = await buildRenderContextFromSite(
    url.pathname,
    freshEffective,
    workerEnv,
    ssrHost,
    true,
  );
  const raw = await fetchRawRouteData(
    db,
    ctx.resolvedLocale.strippedPath,
    url,
    ctx.site,
    ssrHost,
    ctx.siteViewModel.locale,
    options?.execCtx,
  );
  return { ...ctx, site: raw.site, ...raw.page, ssrHost };
}

export async function tryLoadRawPluginPage(
  url: URL,
  workerEnv: WorkerRenderEnv,
  d1Bookmark?: string,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
  execCtx?: SsrExecutionContext,
): Promise<Response | null> {
  if (ssrHost.reconciler.getRegisteredIds().length === 0) return null;
  const db =
    d1Bookmark && typeof workerEnv.DB.withSession === "function"
      ? (workerEnv.DB.withSession(d1Bookmark) as unknown as D1Database)
      : workerEnv.DB;
  const rawSite = await fetchSiteContextWithConfig(db);
  const effectiveSite = await resolveEffectiveSite(rawSite, workerEnv, ssrHost);
  const locale = resolveLocaleFromPath(
    url.pathname,
    effectiveSite.i18n.enabledLocales,
    effectiveSite.i18n.defaultLocale,
  );
  const matched = await ssrHost.matchAndLoadPage(
    locale.strippedPath,
    url,
    db,
    effectiveSite as unknown as Record<string, unknown>,
    locale.locale,
    execCtx ? { execCtx } : undefined,
  );
  const raw = matched?.loaded.rawResponse;
  if (!raw) return null;
  const headers = new Headers({
    "Content-Type": raw.contentType,
    ...(raw.headers ?? {}),
  });
  if (raw.cacheControl) {
    headers.set("Cache-Control", raw.cacheControl);
  } else {
    applyPublicPageHeaders(
      headers,
      effectiveSite.initialized,
      effectiveSite.cacheEpoch,
      Boolean(d1Bookmark),
    );
  }
  return new Response(raw.body, { status: raw.status ?? 200, headers });
}
