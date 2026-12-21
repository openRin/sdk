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
  type WorkerAppConfig,
  type WorkerNonMutatingRouteRule,
} from "../runtime-config.ts";

/**
 * Default non-mutating API write rules kept for backward compatibility with
 * bundled `@openrin/plugin-mcp` and `@openrin/plugin-auth`.
 */
export const DEFAULT_NON_MUTATING_API_ROUTES: readonly WorkerNonMutatingRouteRule[] = [
  { path: "/api/mcp", unlessMutatedHeader: true },
  { path: "/api/v1/auth/", exclude: ["/api/v1/auth/profile"] },
];

export function matchesNonMutatingApiRoute(
  pathname: string,
  response: Response,
  rules: readonly WorkerNonMutatingRouteRule[] = DEFAULT_NON_MUTATING_API_ROUTES,
): boolean {
  const isMutated = response.headers.get(MUTATED_HEADER) === "1";
  // Evaluate exact rules first so they can refine broader prefix rules.
  for (const rule of rules) {
    if (rule.path.endsWith("/") || pathname !== rule.path) continue;
    return !(rule.unlessMutatedHeader && isMutated);
  }
  for (const rule of rules) {
    if (!rule.path.endsWith("/") || !pathname.startsWith(rule.path)) continue;
    if (rule.exclude?.includes(pathname)) continue;
    if (rule.unlessMutatedHeader && isMutated) continue;
    return true;
  }
  return false;
}

const apiRouterCache = new WeakMap<WorkerAppConfig, Promise<Router<ServerEnv>>>();

async function getApiRouter(): Promise<{ router: Router<ServerEnv>; bootMs: number }> {
  const config = getWorkerAppConfig();
  let pending = apiRouterCache.get(config);
  if (!pending) {
    const t0 = performance.now();
    pending = Promise.all([loadThemeMetadataFromConfig(), loadFeatureManifestsFromConfig()])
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
            hasAdmin: config.hasAdmin,
            aotDispatch: config.aotDispatch,
            onKernelInit: config.hooks?.onApiKernelInit,
            getBuiltinNavItems: (site, env) => resolveBuiltinNavItems(site, env),
          }),
        );
        return root;
      })
      .catch((err) => {
        apiRouterCache.delete(config);
        throw err;
      });
    apiRouterCache.set(config, pending);
    const router = await pending;
    return { router, bootMs: Math.round((performance.now() - t0) * 10) / 10 };
  }
  const router = await pending;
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
  const hooks = getWorkerAppConfig().hooks;
  const customRules = hooks?.nonMutatingApiRoutes;
  const rules = customRules?.length
    ? [...DEFAULT_NON_MUTATING_API_ROUTES, ...customRules]
    : DEFAULT_NON_MUTATING_API_ROUTES;
  const isNonMutatingPublicWrite = hooks?.shouldSkipApiInvalidation
    ? hooks.shouldSkipApiInvalidation({ request, response: res, pathname, method })
    : matchesNonMutatingApiRoute(pathname, res, rules);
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
