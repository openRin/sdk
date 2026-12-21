import type { RinEnv } from "@openrin/server";
import {
  buildServedCacheResponse,
  hasD1BookmarkCookie,
  matchEdgePage,
  storeEdgePage,
} from "./lib/edge-cache.ts";
import type { WorkerContext } from "./lib/router.ts";
import { getWorkerAppConfig } from "./runtime-config.ts";

export function isLocalizedFeedPath(pathname: string): boolean {
  if (pathname.charCodeAt(0) !== 47) return false;
  const secondSlash = pathname.indexOf("/", 1);
  if (secondSlash !== 3 && secondSlash !== 6) return false;
  const isAlpha = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  if (!isAlpha(pathname.charCodeAt(1)) || !isAlpha(pathname.charCodeAt(2))) {
    return false;
  }
  if (secondSlash === 6) {
    if (
      pathname.charCodeAt(3) !== 45 ||
      !isAlpha(pathname.charCodeAt(4)) ||
      !isAlpha(pathname.charCodeAt(5))
    ) {
      return false;
    }
  }
  const suffix = pathname.slice(secondSlash + 1).toLowerCase();
  return suffix === "rss.xml" || suffix === "atom.xml" || suffix === "feed.json";
}

function withImmutableHeader(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function withNoCacheHeader(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-cache, must-revalidate");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function serveAdminHtmlWithFavicon(
  assetResponse: Response,
  env: RinEnv,
  userAgent?: string | null,
): Promise<Response> {
  if (!env.DB) {
    return withNoCacheHeader(assetResponse);
  }
  try {
    const [{ readCachedSiteFaviconBundle }, { injectFaviconIntoAdminHtml }] = await Promise.all([
      import("@openrin/server/meta"),
      import("./lib/admin-html.ts"),
    ]);
    const { favicon, variants } = await readCachedSiteFaviconBundle(env.DB);
    if (!favicon) {
      return withNoCacheHeader(assetResponse);
    }
    const html = await assetResponse.text();
    const headers = new Headers(assetResponse.headers);
    headers.set("Cache-Control", "no-cache, must-revalidate");
    headers.delete("Content-Length");
    const includeAppleTouchIcon = /iP(?:hone|ad|od)/i.test(userAgent ?? "");
    return new Response(
      injectFaviconIntoAdminHtml(html, favicon, { includeAppleTouchIcon, variants }),
      {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers,
      },
    );
  } catch {
    return withNoCacheHeader(assetResponse);
  }
}

export async function serveEmbeddedAdmin({ request, url, env }: WorkerContext): Promise<Response> {
  if (
    getWorkerAppConfig().hasAdmin === false ||
    env.RIN_DISABLE_EMBEDDED_ADMIN === "true" ||
    !env.ASSETS
  ) {
    return new Response("Not Found", { status: 404 });
  }

  if (url.pathname === "/admin") {
    return Response.redirect(`${url.origin}/admin/`, 302);
  }

  const directAsset = await env.ASSETS.fetch(request);
  if (directAsset.status !== 404) {
    if (url.pathname.startsWith("/admin/assets/")) {
      return withImmutableHeader(directAsset);
    }
    if (directAsset.headers.get("content-type")?.includes("text/html")) {
      return serveAdminHtmlWithFavicon(directAsset, env, request.headers.get("User-Agent"));
    }
    return directAsset;
  }

  if (!url.pathname.startsWith("/admin/assets/")) {
    const spaIndex = await env.ASSETS.fetch(new Request(new URL("/admin/", url.origin), request));
    if (spaIndex.status >= 200 && spaIndex.status < 300) {
      return serveAdminHtmlWithFavicon(spaIndex, env, request.headers.get("User-Agent"));
    }
  }

  return new Response("Not Found", { status: 404 });
}

async function renderAndStorePublic(
  request: Request,
  env: RinEnv,
  ctx: ExecutionContext | undefined,
  renderFn: (req: Request, env: RinEnv, ctx?: ExecutionContext) => Promise<Response>,
  allowContentType: (contentType: string) => boolean,
): Promise<Response> {
  const res = await renderFn(request, env, ctx);
  const contentType = res.headers.get("content-type") ?? "";
  const cacheControl = res.headers.get("cache-control") ?? "";
  if (
    env.RIN_DISABLE_EDGE_CACHE !== "true" &&
    res.status === 200 &&
    allowContentType(contentType) &&
    !cacheControl.includes("no-store")
  ) {
    return storeEdgePage(request.url, res, request);
  }
  return res;
}

function isPublicSsrContentType(contentType: string): boolean {
  return (
    contentType.includes("text/html") ||
    contentType.includes("image/svg+xml") ||
    contentType.includes("application/xml") ||
    contentType.includes("application/json")
  );
}

function isFeedOrSitemapContentType(contentType: string): boolean {
  return contentType.includes("xml") || contentType.includes("json");
}

export function isSameOriginRead(request: Request, url: URL): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const origin = request.headers.get("origin");
  return !origin || origin === url.origin;
}

export function isSameOriginOrNoOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  return !origin || origin === url.origin;
}

export async function handleStaticAsset({
  request,
  pathname,
  env,
}: WorkerContext): Promise<Response> {
  if (env.ASSETS) {
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) {
      if (pathname.startsWith("/assets/") || pathname.startsWith("/fonts/")) {
        return withImmutableHeader(asset);
      }
      return asset;
    }
  }
  return new Response("Not Found", { status: 404 });
}

async function handleCachedPublic(
  { request, env, ctx }: WorkerContext,
  renderFn: (req: Request, env: RinEnv, ctx?: ExecutionContext) => Promise<Response>,
  allowContentType: (contentType: string) => boolean,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const isHead = request.method === "HEAD";
  const effectiveRequest = isHead
    ? new Request(request.url, { method: "GET", headers: request.headers })
    : request;

  let res: Response;
  if (env.RIN_DISABLE_EDGE_CACHE !== "true" && !hasD1BookmarkCookie(effectiveRequest)) {
    const hit = await matchEdgePage(effectiveRequest.url);
    if (hit?.fresh) {
      res = buildServedCacheResponse(hit.response, hit.cacheStatus, effectiveRequest);
    } else {
      try {
        res = await renderAndStorePublic(effectiveRequest, env, ctx, renderFn, allowContentType);
        if (hit) {
          void hit.response.body?.cancel().catch(() => {});
        }
      } catch (err) {
        if (hit) {
          res = buildServedCacheResponse(hit.response, "STALE", effectiveRequest);
        } else {
          throw err;
        }
      }
    }
  } else {
    res = await renderAndStorePublic(effectiveRequest, env, ctx, renderFn, allowContentType);
  }

  if (isHead) {
    void res.body?.cancel().catch(() => {});
    return new Response(null, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  }
  return res;
}

export async function handleSsr(ctx: WorkerContext): Promise<Response> {
  return handleCachedPublic(
    ctx,
    async (req, env, execCtx) => {
      const { handleSsrRequest } = await import("./ssr/render-page.tsx");
      return handleSsrRequest(req, env, execCtx);
    },
    isPublicSsrContentType,
  );
}

export async function handleFeedOrSitemap(ctx: WorkerContext): Promise<Response> {
  return handleCachedPublic(
    ctx,
    async (req, env, execCtx) => {
      const { handleMetaRequest } = await import("./handlers/meta.ts");
      return handleMetaRequest(req, env, execCtx);
    },
    isFeedOrSitemapContentType,
  );
}
