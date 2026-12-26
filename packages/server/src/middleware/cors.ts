import { readSetting, SETTING_KEYS } from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import type { MiddlewareHandler } from "../host/router.ts";
import { getIsolateCache, invalidateIsolateCache } from "../infra/isolate-cache.ts";

const CORS_CACHE_TTL_MS = 30_000;

export function invalidateCorsOriginsCache(d1?: D1Database): void {
  if (d1) {
    delete getIsolateCache(d1).corsOrigins;
    return;
  }
  invalidateIsolateCache();
}

async function getAllowedOrigins(
  c: Parameters<MiddlewareHandler<ServerEnv>>[0],
): Promise<{ origins: string[]; cacheHit: boolean }> {
  const now = Date.now();
  const bucket = getIsolateCache(c.env.DB);
  if (bucket.corsOrigins && bucket.corsOrigins.expiresAt > now) {
    return { origins: bucket.corsOrigins.origins, cacheHit: true };
  }

  const db = c.get("db");
  const parsed = await readSetting<unknown>(db, SETTING_KEYS.ADMIN_CORS_ORIGINS, []);
  const origins = Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === "string")
    : [];
  bucket.corsOrigins = { origins, expiresAt: now + CORS_CACHE_TTL_MS };
  return { origins, cacheHit: false };
}

const SAFE_HOST_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:]+\])(?::(\d{1,5}))?$/i;

function isSafeHost(rawHost: string): boolean {
  const match = SAFE_HOST_RE.exec(rawHost);
  if (!match) return false;
  if (match[1] !== undefined) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function isLoopbackHostname(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return clean === "127.0.0.1" || clean === "localhost" || clean === "::1";
}

function isSameOriginRequest(
  origin: string,
  requestUrl: URL,
  getHeader: (name: string) => string | undefined,
  siteOriginEnv?: string,
): boolean {
  if (origin === requestUrl.origin) return true;

  let siteOriginUrl: URL | null = null;
  const rawSiteOrigin = siteOriginEnv?.trim();
  if (rawSiteOrigin) {
    try {
      const parsed = new URL(rawSiteOrigin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        siteOriginUrl = parsed;
        if (parsed.origin === origin) {
          return true;
        }
      }
    } catch {
      // ignore malformed SITE_ORIGIN
    }
  }

  const rawFwdProto = getHeader("X-Forwarded-Proto")?.split(",")[0]?.trim().toLowerCase();
  if (rawFwdProto === "http" || rawFwdProto === "https") {
    if (requestUrl.protocol === "https:" && rawFwdProto === "http") {
      return false;
    }
    const rawFwdHost = getHeader("X-Forwarded-Host")?.split(",")[0]?.trim();
    const rawHeaderHost = getHeader("Host")?.trim();
    const candidateHost = rawFwdHost || rawHeaderHost || requestUrl.host;
    if (candidateHost && isSafeHost(candidateHost)) {
      try {
        const parsedForwarded = new URL(`${rawFwdProto}://${candidateHost}`);
        const trustedHost =
          (isLoopbackHostname(requestUrl.hostname) &&
            isLoopbackHostname(parsedForwarded.hostname)) ||
          parsedForwarded.host === requestUrl.host.toLowerCase() ||
          (siteOriginUrl !== null && parsedForwarded.host === siteOriginUrl.host.toLowerCase());
        if (trustedHost && parsedForwarded.origin === origin) {
          return true;
        }
      } catch {
        // ignore malformed forwarded headers
      }
    }
  }

  return false;
}

export const dynamicCorsMiddleware: MiddlewareHandler<ServerEnv> = async (c, next) => {
  const endTiming = c.get("timing")?.start("cors");
  const origin = c.req.header("Origin");
  if (!origin) {
    endTiming?.("no-origin");
    await next();
    return;
  }

  const requestUrl = new URL(c.req.url);
  let allowed = isSameOriginRequest(
    origin,
    requestUrl,
    (name) => c.req.header(name),
    c.env?.SITE_ORIGIN,
  );
  let corsDesc = "same-origin";
  if (!allowed) {
    const { origins, cacheHit } = await getAllowedOrigins(c);
    allowed = origins.includes(origin);
    corsDesc = cacheHit ? "cache-hit" : "origin-db";
  }
  endTiming?.(corsDesc);

  const method = c.req.method.toUpperCase();
  if (method === "OPTIONS") {
    if (!allowed) {
      return c.body(null, 403);
    }
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers":
          "Content-Type, Authorization, X-D1-Bookmark, If-None-Match, Accept-Language, X-Rin-Locale, Mcp-Session-Id, MCP-Protocol-Version",
        "Access-Control-Expose-Headers": "Server-Timing, X-D1-Bookmark, ETag, Mcp-Session-Id",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      },
    });
  }

  if (
    !allowed &&
    (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE")
  ) {
    const authHeader = c.req.header("Authorization") ?? "";
    if (!/^Bearer\s+/i.test(authHeader.trim())) {
      return c.body(null, 403);
    }
  }

  await next();

  if (allowed) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Access-Control-Expose-Headers", "Server-Timing, X-D1-Bookmark, ETag, Mcp-Session-Id");
    c.header("Vary", "Origin");
  }
};
