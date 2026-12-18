import { createApiApp, type RinEnv, Router, type ServerEnv } from "@openrin/server";
import { getCacheScope, MUTATED_HEADER } from "@openrin/server/cache-scope";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";
import { resolveBuiltinNavItems } from "../lib/render-context.ts";
import { getWorkerAppConfig } from "../runtime-config.ts";

let apiRouter: Router<ServerEnv> | null = null;

function getApiRouter(): { router: Router<ServerEnv>; bootMs: number } {
  if (!apiRouter) {
    const t0 = performance.now();
    const config = getWorkerAppConfig();
    const root = new Router<ServerEnv>();
    root.route(
      "/api",
      createApiApp({
        themes: config.themeMetadata,
        plugins: config.serverPlugins,
        featureManifests: config.featureManifests,
        lockedModuleIds: config.forcedModuleIds,
        declaredBindings: config.declaredBindings,
        buildInfo: config.buildInfo,
        aotDispatch: config.aotDispatch,
        onKernelInit: config.hooks?.onApiKernelInit,
        getBuiltinNavItems: (site, env) => resolveBuiltinNavItems(site, env),
      }),
    );
    apiRouter = root;
    return { router: apiRouter, bootMs: Math.round((performance.now() - t0) * 10) / 10 };
  }
  return { router: apiRouter, bootMs: 0 };
}

export async function handleApiRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const { router, bootMs } = getApiRouter();
  let res = await router.fetch(request, env, ctx);
  if (bootMs > 0) {
    const headers = new Headers(res.headers);
    headers.append("Server-Timing", `api_boot;dur=${bootMs}`);
    res = new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
  const method = request.method;
  const { pathname } = new URL(request.url);
  const isMcpReadOnly = pathname === "/api/mcp" && res.headers.get(MUTATED_HEADER) !== "1";
  const isNonMutatingAuthWrite =
    pathname.startsWith("/api/v1/auth/") && pathname !== "/api/v1/auth/profile";
  const isNonMutatingPublicWrite = isNonMutatingAuthWrite || isMcpReadOnly;
  const cacheScopeHeader = getCacheScope(res.headers);
  if (
    res.ok &&
    method !== "GET" &&
    method !== "HEAD" &&
    method !== "OPTIONS" &&
    !isNonMutatingPublicWrite &&
    cacheScopeHeader !== "none"
  ) {
    invalidateIsolateCaches();
    let nextEpoch: number | undefined;
    let parsedBody: Record<string, unknown> | null = null;
    if (res.headers.get("content-type")?.includes("application/json")) {
      try {
        parsedBody = (await res.clone().json()) as Record<string, unknown>;
        if (typeof parsedBody?.cacheEpoch === "number" && Number.isFinite(parsedBody.cacheEpoch)) {
          nextEpoch = parsedBody.cacheEpoch;
        }
      } catch {
        // Ignore non-JSON bodies
      }
    }
    const requestOrigin = new URL(request.url).origin;
    const origin = env.SITE_ORIGIN?.trim() || requestOrigin;
    await invalidateEdgeEpoch(requestOrigin, nextEpoch);
    if (origin !== requestOrigin) {
      await invalidateEdgeEpoch(origin, nextEpoch);
    }
    const afterHook = getWorkerAppConfig().hooks?.onAfterApiMutation;
    if (afterHook) {
      res = await afterHook({
        request,
        response: res,
        env,
        pathname,
        method,
        origin,
        cacheScopeHeader,
        parsedBody,
      });
    }
  }
  return res;
}
