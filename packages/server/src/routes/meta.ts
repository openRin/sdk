import { buildVariantStorageKey, getFallbackPresetsForWidth } from "@openrin/contracts";
import { resolveImagesBinding, resolveR2Bucket } from "../bindings/cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { Router, type RouterContext } from "../host/router.ts";
import { serverTimingMiddleware } from "../infra/timing.ts";
import { maybeTransformImageResponse } from "../media/image-transform.ts";
import { DEFAULT_MEDIA_CACHE_CONTROL } from "../storage/headers.ts";
import {
  decodeBlobKey,
  FAVICON_CACHE_CONTROL,
  invalidateMetaSettingCaches,
  matchesIfNoneMatch,
  readCachedFaviconAndOptionalS3,
  readCachedMediaAndOptionalS3,
  readCachedSiteFavicon,
  readCachedSiteFaviconBundle,
  serveBlobKey,
} from "./meta-blob.ts";

export { invalidateMetaSettingCaches, readCachedSiteFavicon, readCachedSiteFaviconBundle };

export type MetaExtraRouteRegistrar = (app: Router<ServerEnv>) => void | Promise<void>;

export interface PublicMetaAppOptions {
  extraRoutes?: ReadonlyArray<MetaExtraRouteRegistrar>;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars in redirect targets
const REDIRECT_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function isSafeRedirectLocation(raw: string, requestPath?: string): boolean {
  if (!raw || raw.includes("\\") || REDIRECT_CONTROL_CHAR_RE.test(raw)) return false;
  if (raw.startsWith("/") && !raw.startsWith("//")) {
    try {
      const resolvedPath = new URL(raw, "https://local.invalid").pathname;
      if (requestPath && resolvedPath === requestPath) return false;
      return true;
    } catch {
      return false;
    }
  }
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

function getDefaultEdgeCache(): Cache | null {
  if (typeof caches !== "undefined" && "default" in caches) {
    const cache = (caches as unknown as { default?: Cache }).default;
    if (cache && typeof cache.match === "function" && typeof cache.put === "function") {
      return cache;
    }
  }
  return null;
}

function isCacheablePublicBlobResponse(res: Response): boolean {
  if (res.status !== 200) return false;
  const cacheControl = (res.headers.get("cache-control") ?? "").toLowerCase();
  if (
    !cacheControl.includes("public") ||
    cacheControl.includes("no-store") ||
    cacheControl.includes("private")
  ) {
    return false;
  }
  const vary = res.headers.get("vary") ?? "";
  if (/\baccept\b(?!-encoding)/i.test(vary)) {
    return false;
  }
  return true;
}

function buildBlobCacheKey(rawUrl: string): Request {
  const url = new URL(rawUrl);
  url.hash = "";
  return new Request(url.toString(), { method: "GET" });
}

function attachBuiltinMetaRoutes(app: Router<ServerEnv>): Router<ServerEnv> {
  async function serveDynamicFavicon(c: {
    req: { path: string; method: string; url: string };
    env: ServerEnv["Bindings"];
    text: (t: string, s: 400 | 404 | 500) => Response;
  }): Promise<Response> {
    const method = c.req.method === "HEAD" ? "HEAD" : "GET";
    const needS3 = !resolveR2Bucket(c.env);
    const { favicon: siteFavicon, s3 } = await readCachedFaviconAndOptionalS3(c.env.DB, needS3);

    if (siteFavicon.startsWith("/blob/")) {
      const faviconPath = siteFavicon.split(/[?#]/, 1)[0] ?? "";
      const key = decodeBlobKey(faviconPath);
      if (key) {
        try {
          const blobRes = await serveBlobKey(key, method, c.env, FAVICON_CACHE_CONTROL, s3);
          if (blobRes) return blobRes;
        } catch {
          // Degrade gracefully on transient storage failures
        }
      }
    } else if (isSafeRedirectLocation(siteFavicon, c.req.path)) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: siteFavicon,
          "Cache-Control": FAVICON_CACHE_CONTROL,
        },
      });
    }

    return new Response(method === "HEAD" ? null : "Not Found", {
      status: 404,
      headers: {
        "Cache-Control": "no-cache",
      },
    });
  }

  for (const faviconPath of ["/favicon.ico", "/favicon.png", "/apple-touch-icon.png"] as const) {
    app.get(faviconPath, serveDynamicFavicon);
  }

  app.get("/robots.txt", (c) => {
    const origin = new URL(c.req.url).origin;
    const lines = [
      "User-agent: *",
      "Allow: /",
      "Disallow: /admin/",
      "Disallow: /api/",
      `Sitemap: ${origin}/sitemap.xml`,
    ];
    return c.text(lines.join("\n"), 200, {
      "Cache-Control": "public, max-age=86400",
    });
  });

  async function resolveBlobFromOrigin(
    c: RouterContext<ServerEnv>,
    key: string,
    method: "GET" | "HEAD",
    ifNoneMatch: string | null,
  ): Promise<Response> {
    const needS3 = !resolveR2Bucket(c.env);
    const { mediaCacheControl, s3 } = await readCachedMediaAndOptionalS3(c.env.DB, needS3);
    const cacheOverride =
      mediaCacheControl !== DEFAULT_MEDIA_CACHE_CONTROL ? mediaCacheControl : undefined;

    if (
      method === "GET" &&
      !key.startsWith("_variants/") &&
      !key.startsWith("_site/") &&
      !(key.toLowerCase().endsWith(".gif") && !resolveImagesBinding(c.env))
    ) {
      const reqUrl = new URL(c.req.raw.url);
      const rawW = reqUrl.searchParams.get("w") ?? reqUrl.searchParams.get("width");
      if (rawW) {
        const w = Number.parseInt(rawW, 10);
        if (Number.isFinite(w) && w >= 16 && w <= 4096) {
          const presets = getFallbackPresetsForWidth(w);
          if (presets.length > 0) {
            const settled = await Promise.allSettled(
              presets.map(async (preset) => ({
                preset,
                res: await serveBlobKey(
                  buildVariantStorageKey(key, preset),
                  "GET",
                  c.env,
                  mediaCacheControl,
                  s3,
                  ifNoneMatch,
                ),
              })),
            );
            let winner: { preset: (typeof presets)[number]; res: Response } | null = null;
            let firstError: unknown;
            let hasError = false;
            for (const entry of settled) {
              if (entry.status === "fulfilled") {
                if (entry.value.res) {
                  if (!winner) {
                    winner = { preset: entry.value.preset, res: entry.value.res };
                  } else {
                    void entry.value.res.body?.cancel().catch(() => {});
                  }
                }
              } else if (!hasError && !winner) {
                firstError = entry.reason;
                hasError = true;
              }
            }
            if (winner) {
              const headers = new Headers(winner.res.headers);
              headers.set("X-Rin-Image-Transform", `pregenerated-${winner.preset}`);
              return new Response(winner.res.body, {
                status: winner.res.status,
                statusText: winner.res.statusText,
                headers,
              });
            }
            if (hasError) {
              throw firstError;
            }
          }
        }
      }
    }

    const res = await serveBlobKey(key, method, c.env, cacheOverride, s3, ifNoneMatch);
    if (!res) {
      return c.text("Not Found", 404);
    }
    if (method === "GET" && res.status === 200) {
      return maybeTransformImageResponse(c.env, c.req.raw, res);
    }
    return res;
  }

  async function serveBlob(c: RouterContext<ServerEnv>): Promise<Response> {
    const key = decodeBlobKey(c.req.path);
    if (!key) {
      return c.text("Bad Request", 400);
    }
    const method = c.req.method === "HEAD" ? "HEAD" : "GET";
    const ifNoneMatch = c.req.raw.headers.get("If-None-Match");

    const canUseEdgeCache = !c.req.header("range") && !c.req.header("authorization");
    const edgeCache = canUseEdgeCache ? getDefaultEdgeCache() : null;
    const cacheKey = edgeCache ? buildBlobCacheKey(c.req.raw.url) : null;

    if (edgeCache && cacheKey) {
      try {
        const cached = await edgeCache.match(cacheKey);
        if (cached) {
          const etag = cached.headers.get("etag");
          if (etag && matchesIfNoneMatch(ifNoneMatch, etag)) {
            void cached.body?.cancel().catch(() => {});
            return new Response(null, { status: 304, headers: cached.headers });
          }
          if (method === "HEAD") {
            void cached.body?.cancel().catch(() => {});
            return new Response(null, { status: cached.status, headers: cached.headers });
          }
          return cached;
        }
      } catch {
        // Cache API lookup is best-effort
      }
    }

    const res = await resolveBlobFromOrigin(c, key, method, ifNoneMatch);

    if (edgeCache && cacheKey && method === "GET" && isCacheablePublicBlobResponse(res)) {
      try {
        await edgeCache.put(cacheKey, res.clone());
      } catch {
        // Cache API persistence is best-effort
      }
    }

    if (res.status === 200 && ifNoneMatch) {
      const etag = res.headers.get("etag");
      if (etag && matchesIfNoneMatch(ifNoneMatch, etag)) {
        void res.body?.cancel().catch(() => {});
        return new Response(null, { status: 304, headers: res.headers });
      }
    }

    return res;
  }

  app.get("/blob/*", serveBlob);

  return app;
}

export function createPublicMetaApp(options?: PublicMetaAppOptions): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.use("*", serverTimingMiddleware);

  for (const register of options?.extraRoutes ?? []) {
    const maybePromise = register(app);
    if (maybePromise && typeof (maybePromise as PromiseLike<void>).then === "function") {
      throw new TypeError(
        "Async metaExtraRoutes require createPublicMetaAppAsync() instead of createPublicMetaApp().",
      );
    }
  }

  return attachBuiltinMetaRoutes(app);
}

export async function createPublicMetaAppAsync(
  options?: PublicMetaAppOptions,
): Promise<Router<ServerEnv>> {
  const app = new Router<ServerEnv>();
  app.use("*", serverTimingMiddleware);

  for (const register of options?.extraRoutes ?? []) {
    await register(app);
  }

  return attachBuiltinMetaRoutes(app);
}
