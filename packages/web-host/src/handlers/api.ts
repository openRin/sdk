import {
  createApiApp,
  normalizePrimaryD1Env,
  type RinEnv,
  Router,
  resolveMirrorBucket,
  type ServerEnv,
} from "@openrin/server";
import { invalidateAuthCache } from "@openrin/server/auth";
import {
  consumeWriteProvenance,
  isPublicFallbackTag,
  lookupAffectedPages,
} from "@openrin/server/input-provenance";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";
import { resolveBuiltinNavItems } from "../lib/render-context.ts";
import {
  getWorkerAppConfig,
  loadFeatureManifestsFromConfig,
  loadThemeMetadataFromConfig,
  type WorkerAppConfig,
} from "../runtime-config.ts";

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

function touchesAuthTables(tags: readonly string[]): boolean {
  return tags.some(
    (t) =>
      t === "table:users" ||
      t.startsWith("table:users.") ||
      t === "table:sessions" ||
      t === "table:api_tokens" ||
      t === "table:oauth_accounts",
  );
}

export async function handleApiRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const { router, bootMs } = await getApiRouter();
  const rawRes = await router.fetch(request, env, ctx);
  const provenance = consumeWriteProvenance(rawRes);
  let res = rawRes;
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
  const isMutatingSuccess = res.ok && method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  if (!isMutatingSuccess || !provenance) return res;

  const { mutatedTags, structuralTables } = provenance;
  const db = env.DB ?? normalizePrimaryD1Env(env).DB;
  if (db && touchesAuthTables(mutatedTags)) {
    invalidateAuthCache(db);
  }
  if (mutatedTags.length === 0 && structuralTables.length === 0) return res;

  try {
    const mirrorBucket = resolveMirrorBucket(env)?.bucket;
    const lookup = db
      ? await lookupAffectedPages(db, mutatedTags, 200, mirrorBucket)
      : { paths: [], overflow: false, hasIndex: false };
    const shouldInvalidate =
      lookup.paths.length > 0 ||
      lookup.overflow ||
      structuralTables.length > 0 ||
      (!lookup.hasIndex && mutatedTags.some(isPublicFallbackTag));

    if (!shouldInvalidate) return res;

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
    const { pathname } = new URL(request.url);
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
        parsedBody,
        mutatedTags,
        affectedPaths: lookup.paths,
        overflow: lookup.overflow,
        structuralTables,
      });
    }
  } catch (err) {
    console.error(
      "[api] Post-mutation cache invalidation failed; returning committed response:",
      err,
    );
  }
  return res;
}
