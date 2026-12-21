import { anyOf, exact, fallback, prefix, type WorkerRoute } from "./lib/router.ts";
import { getWorkerAppConfig } from "./runtime-config.ts";
import {
  handleFeedOrSitemap,
  handleSsr,
  handleStaticAsset,
  isLocalizedFeedPath,
  isSameOriginOrNoOrigin,
  isSameOriginRead,
  serveEmbeddedAdmin,
} from "./worker-handlers.ts";

const FEED_SITEMAP_EXACT_PATHS = ["/sitemap.xml", "/rss.xml", "/atom.xml", "/feed.json"];
const META_EXACT_PATHS = ["/robots.txt", "/favicon.ico", "/favicon.png", "/apple-touch-icon.png"];

export const BASE_ROUTES: readonly WorkerRoute[] = [
  {
    name: "internal-deny",
    match: prefix("/__rin_meta"),
    handle: () => new Response("Not Found", { status: 404 }),
  },
  {
    name: "embedded-admin",
    match: prefix("/admin"),
    handle: serveEmbeddedAdmin,
  },
  {
    name: "health-fast",
    match: ({ pathname, request, url }) =>
      pathname === "/api/v1/health" && isSameOriginRead(request, url),
    handle: async ({ env, request }) => {
      const { handleHealthRequest } = await import("@openrin/server/health");
      const config = getWorkerAppConfig();
      return handleHealthRequest(
        env,
        request.method === "HEAD",
        config.declaredBindings,
        config.buildInfo?.appVersion ?? config.buildInfo?.sdkVersion,
        config.hasAdmin !== false,
      );
    },
  },
  {
    name: "site-fast",
    match: ({ pathname, request, url }) =>
      pathname === "/api/v1/site" && isSameOriginRead(request, url),
    handle: async ({ request, env }) => {
      const { handleSiteFastRequest } = await import("./handlers/site-fast.ts");
      return handleSiteFastRequest(request, env);
    },
  },
  {
    name: "mcp-fast",
    match: ({ pathname, request, url }) =>
      pathname === "/api/mcp" && request.method === "POST" && isSameOriginOrNoOrigin(request, url),
    handle: async ({ request, env, ctx }) => {
      const { handleMcpFastRequest } = await import("./handlers/mcp-fast.ts");
      return handleMcpFastRequest(request, env, ctx);
    },
  },
  {
    name: "api",
    match: prefix("/api"),
    handle: async ({ request, env, ctx }) => {
      const { handleApiRequest } = await import("./handlers/api.ts");
      return handleApiRequest(request, env, ctx);
    },
  },
  {
    name: "feeds-sitemap",
    match: anyOf(exact(...FEED_SITEMAP_EXACT_PATHS), ({ pathname }) =>
      isLocalizedFeedPath(pathname),
    ),
    handle: handleFeedOrSitemap,
  },
  {
    name: "meta-blobs",
    match: anyOf(exact(...META_EXACT_PATHS), prefix("/blob/")),
    handle: async ({ request, env, ctx }) => {
      const { handleMetaRequest } = await import("./handlers/meta.ts");
      return handleMetaRequest(request, env, ctx);
    },
  },
  {
    name: "cf-live",
    match: prefix("/_live/"),
    handle: async ({ request, env }) => {
      const { handleLiveRequest } = await import("./handlers/live.ts");
      return handleLiveRequest(request, env);
    },
  },
  {
    name: "static-assets",
    match: anyOf(prefix("/assets/"), prefix("/fonts/")),
    handle: handleStaticAsset,
  },
  {
    name: "ssr",
    match: fallback(),
    handle: handleSsr,
  },
];

export function buildWorkerRoutes(
  extraRoutes?: readonly WorkerRoute[],
  fastRoutes?: readonly WorkerRoute[],
): readonly WorkerRoute[] {
  const hasExtra = Boolean(extraRoutes && extraRoutes.length > 0);
  const hasFast = Boolean(fastRoutes && fastRoutes.length > 0);
  if (!hasExtra && !hasFast) {
    return BASE_ROUTES;
  }
  let routes = BASE_ROUTES;
  if (hasFast) {
    const apiIdx = routes.findIndex((r) => r.name === "api");
    routes =
      apiIdx === -1
        ? [...fastRoutes!, ...routes]
        : [...routes.slice(0, apiIdx), ...fastRoutes!, ...routes.slice(apiIdx)];
  }
  if (hasExtra) {
    const ssrFallback = routes[routes.length - 1]!;
    routes = [...routes.slice(0, -1), ...extraRoutes!, ssrFallback];
  }
  return routes;
}
