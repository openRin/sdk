import type { SiteBootstrapResponse } from "@openrin/contracts";
import { parseLockedModuleIds, resolveBundledModuleStates } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { matchesIfNoneMatch } from "../lib/edge-cache.ts";
import {
  fetchSiteContextWithConfig,
  getWorkerAppConfig,
  loadThemeMetadataFromConfig,
} from "../runtime-config.ts";

/**
 * Ultra-light standalone handler for `GET /api/v1/site` without booting ServerPluginHost.
 */
export async function handleSiteFastRequest(request: Request, env: RinEnv): Promise<Response> {
  const config = getWorkerAppConfig();
  const [themeMetadata, rawSite] = await Promise.all([
    loadThemeMetadataFromConfig(),
    fetchSiteContextWithConfig(env.DB),
  ]);
  const themeSig = themeMetadata.map((t) => `${t.id}@${t.version}`).join(",");
  const lockedIds = parseLockedModuleIds(
    env.RIN_FORCE_PLUGINS,
    config.featureManifests,
    config.forcedModuleIds,
  );
  const effectiveThemeId =
    themeMetadata.find((t) => t.id === rawSite.activeThemeId)?.id ??
    themeMetadata[0]?.id ??
    rawSite.activeThemeId;
  const site = {
    ...rawSite,
    activeThemeId: effectiveThemeId,
    modules: resolveBundledModuleStates(rawSite.modules, config.featureManifests, lockedIds),
  };
  const lockSig = [...lockedIds].sort().join(",");
  const etag = `W/"site-e${site.cacheEpoch}-${site.initialized ? 1 : 0}-${themeSig}-${lockSig}"`;

  const headers = new Headers({
    ETag: etag,
    "Cache-Control": site.initialized
      ? "public, max-age=15, s-maxage=60, stale-while-revalidate=300"
      : "no-store",
  });
  if (matchesIfNoneMatch(request.headers.get("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(null, { status: 200, headers });
  }

  const payload: SiteBootstrapResponse = {
    site,
    themes: [...themeMetadata],
  };
  return Response.json(payload, { headers });
}
