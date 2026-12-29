import type { PublicSiteConfig } from "@openrin/contracts/lite";
import { renderHtmlDocument } from "@openrin/jsx";
import type { RinEnv } from "@openrin/server";
import { createFieldTraceProxy, wrapD1ForReadTrace } from "@openrin/server/input-provenance";
import { ensurePrivatePluginPrefixesRegistered } from "../lib/provenance.ts";
import { applyPublicPageHeaders } from "../lib/render-context.ts";
import { type LoadRouteOptions, loadRoute, tryLoadRawPluginPage } from "../lib/route-loader.ts";
import { getWorkerAppConfig } from "../runtime-config.ts";
import { renderThemeRoute } from "./page-registry.tsx";

const BOOKMARK_COOKIE_RE = /^[a-zA-Z0-9._:-]{1,256}$/;

function readD1BookmarkCookie(request: Request): string | undefined {
  const rawCookie = request.headers.get("cookie");
  if (!rawCookie) return undefined;
  for (const part of rawCookie.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name !== "rin_d1_bm") continue;
    try {
      const value = decodeURIComponent(part.slice(eq + 1).trim()).trim();
      return BOOKMARK_COOKIE_RE.test(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export interface SsrRequestOptions {
  preloadedSite?: PublicSiteConfig;
  traceDeps?: Set<string>;
}

export async function handleSsrRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
  options?: SsrRequestOptions,
): Promise<Response> {
  if (!env?.DB) {
    return new Response("Service Unavailable: No D1 database binding configured.", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }
  const url = new URL(request.url);
  const bookmark = readD1BookmarkCookie(request);
  const config = getWorkerAppConfig();
  if (config.themes.length === 0) {
    if (config.ssrPlugins.length > 0) {
      try {
        const rawRes = await tryLoadRawPluginPage(url, env, bookmark, undefined, ctx);
        if (rawRes) return rawRes;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/no such table/i.test(msg)) throw err;
      }
    }
    return new Response("Not Found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }
  let route: Awaited<ReturnType<typeof loadRoute>>;
  if (options?.traceDeps) {
    ensurePrivatePluginPrefixesRegistered(config);
  }
  const tracedEnv = options?.traceDeps
    ? { ...env, DB: wrapD1ForReadTrace(env.DB, options.traceDeps) }
    : env;
  const baseLoadOpts: LoadRouteOptions | undefined =
    options || ctx ? { ...options, ...(ctx ? { execCtx: ctx } : {}) } : undefined;
  const loadOpts: LoadRouteOptions | undefined =
    options?.traceDeps && options.preloadedSite
      ? {
          ...baseLoadOpts,
          preloadedSite: createFieldTraceProxy(options.preloadedSite, "site", options.traceDeps),
        }
      : baseLoadOpts;
  try {
    route = await loadRoute(url, tracedEnv, bookmark, undefined, loadOpts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      /no such table/i.test(msg) &&
      config.hasAdmin !== false &&
      env.RIN_DISABLE_EMBEDDED_ADMIN !== "true"
    ) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${url.origin}/admin/setup`,
          "Cache-Control": "no-store",
        },
      });
    }
    throw err;
  }
  if (route.mode === "plugin" && route.pluginPage.loaded.rawResponse) {
    const raw = route.pluginPage.loaded.rawResponse;
    const headers = new Headers({
      "Content-Type": raw.contentType,
      ...(raw.headers ?? {}),
    });
    if (raw.cacheControl) {
      headers.set("Cache-Control", raw.cacheControl);
    } else {
      applyPublicPageHeaders(
        headers,
        route.site.initialized,
        route.site.cacheEpoch,
        Boolean(bookmark),
      );
    }
    return new Response(raw.body, { status: raw.status ?? 200, headers });
  }
  const html = renderHtmlDocument(renderThemeRoute(url, route));
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8" });
  const missing = route.mode === "not_found";
  if (missing) {
    headers.set("Cache-Control", "no-store");
  } else {
    applyPublicPageHeaders(
      headers,
      route.site.initialized,
      route.site.cacheEpoch,
      Boolean(bookmark),
    );
  }
  return new Response(html, { status: missing ? 404 : 200, headers });
}
