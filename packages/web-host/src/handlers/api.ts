import {
  createApiApp,
  normalizePrimaryD1Env,
  type RinEnv,
  Router,
  type ServerEnv,
} from "@openrin/server";
import { invalidateAuthCache } from "@openrin/server/auth";
import { getCacheScope, MUTATED_HEADER } from "@openrin/server/cache-scope";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";
import { resolveBuiltinNavItems } from "../lib/render-context.ts";
import {
  getWorkerAppConfig,
  loadFeatureManifestsFromConfig,
  loadThemeMetadataFromConfig,
} from "../runtime-config.ts";

let apiRouterPromise: Promise<Router<ServerEnv>> | null = null;

async function getApiRouter(): Promise<{ router: Router<ServerEnv>; bootMs: number }> {
  if (!apiRouterPromise) {
    const t0 = performance.now();
    const config = getWorkerAppConfig();
    apiRouterPromise = Promise.all([
      loadThemeMetadataFromConfig(),
      loadFeatureManifestsFromConfig(),
    ])
      .then(([themeMetadata, featureManifests]) => {
        const root = new Router<ServerEnv>();
        root.route(
          "/api",
          createApiApp({
            themes: themeMetadata,
            plugins: config.serverPlugins,
            featureManifests,
            lockedModuleIds: config.forcedModuleIds,
            declaredBindings: config.declaredBindings,
            buildInfo: config.buildInfo,
            aotDispatch: config.aotDispatch,
            onKernelInit: config.hooks?.onApiKernelInit,
            getBuiltinNavItems: (site, env) => resolveBuiltinNavItems(site, env),
          }),
        );
        return root;
      })
      .catch((err) => {
        apiRouterPromise = null;
        throw err;
      });
    const router = await apiRouterPromise;
    return { router, bootMs: Math.round((performance.now() - t0) * 10) / 10 };
  }
  const router = await apiRouterPromise;
  return { router, bootMs: 0 };
}

export async function handleApiRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const { router, bootMs } = await getApiRouter();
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
  const isMutatingSuccess =
    res.ok &&
    method !== "GET" &&
    method !== "HEAD" &&
    method !== "OPTIONS" &&
    !isNonMutatingPublicWrite;
  if (isMutatingSuccess && cacheScopeHeader === "none") {
    const db = env.DB ?? normalizePrimaryD1Env(env).DB;
    if (db) {
      invalidateAuthCache(db);
    }
  }
  if (isMutatingSuccess && cacheScopeHeader !== "none") {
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
