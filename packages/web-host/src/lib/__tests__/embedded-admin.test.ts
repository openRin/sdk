import { describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import { createWorkerHandler } from "../../worker.ts";

const worker = createWorkerHandler({
  themes: [
    {
      id: "stub",
      name: "Stub",
      version: "1.0.0",
      description: "",
      settingsSchema: [],
      Layout: ({ children }) => children,
      pages: { NotFound: () => "Not Found" },
    },
  ],
  themeMetadata: [],
  serverPlugins: [],
  ssrPlugins: [],
  featureManifests: [],
  forcedModuleIds: [],
  aotDispatch: {
    resolveRoutePluginIds: () => [],
  } as never,
});

describe("Embedded Admin SPA fallback", () => {
  test("serves /admin/modules?gh_app=created with 200 SPA HTML instead of 307 /admin/index.html redirect", async () => {
    const env = {
      DB: {} as D1Database,
      ASSETS: {
        async fetch(input: RequestInfo | URL) {
          const url = new URL(
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
          );
          if (url.pathname === "/admin/index.html") {
            return new Response(null, { status: 307, headers: { Location: "/admin/" } });
          }
          if (url.pathname === "/admin/") {
            return new Response("<!doctype html><html><body>Admin SPA</body></html>", {
              status: 200,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            });
          }
          if (url.pathname === "/admin/assets/app.js") {
            return new Response("console.log('admin')", {
              status: 200,
              headers: { "Content-Type": "application/javascript" },
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      } as Fetcher,
    } satisfies RinEnv;

    const callFetch = (req: Request) =>
      worker.fetch!(
        req as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
        env,
        {} as ExecutionContext,
      );

    const res = await callFetch(
      new Request("https://rin.example/admin/modules/deploy?gh_app=created"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-cache, must-revalidate");
    expect(await res.text()).toContain("Admin SPA");

    const legacyRes = await callFetch(
      new Request("https://rin.example/admin/modules?gh_app=created"),
    );
    expect(legacyRes.status).toBe(200);
    expect(await legacyRes.text()).toContain("Admin SPA");

    const indexRes = await callFetch(new Request("https://rin.example/admin/"));
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("Cache-Control")).toBe("no-cache, must-revalidate");

    const assetRes = await callFetch(new Request("https://rin.example/admin/assets/app.js"));
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

    const dottedAdminRes = await callFetch(new Request("https://rin.example/admin/entries/v1.0.0"));
    expect(dottedAdminRes.status).toBe(200);
    expect(await dottedAdminRes.text()).toContain("Admin SPA");

    const missingBuildAsset = await callFetch(new Request("https://rin.example/assets/missing.js"));
    expect(missingBuildAsset.status).toBe(404);
  });

  test("falls back to SSR for non-asset dotted routes like /tags/node.js", async () => {
    let ssrCalled = false;
    const env = {
      DB: {
        prepare() {
          ssrCalled = true;
          throw new Error("stop-after-ssr-dispatch");
        },
      } as unknown as D1Database,
      ASSETS: {
        async fetch() {
          return new Response("Not Found", { status: 404 });
        },
      } as unknown as Fetcher,
    } satisfies RinEnv;

    try {
      await worker.fetch!(
        new Request("https://rin.example/tags/node.js") as unknown as Parameters<
          NonNullable<typeof worker.fetch>
        >[0],
        env,
        {} as ExecutionContext,
      );
    } catch {
      // Expected sentinel throw from mock DB inside SSR
    }
    expect(ssrCalled).toBe(true);
  });

  test("injectFaviconIntoAdminHtml replaces data:, icon link and preserves empty when unset", async () => {
    const { injectFaviconIntoAdminHtml } = await import("../admin-html.ts");
    const baseHtml = '<html><head><link rel="icon" href="data:," /></head><body></body></html>';

    expect(injectFaviconIntoAdminHtml(baseHtml, "")).toBe(baseHtml);

    const injected = injectFaviconIntoAdminHtml(baseHtml, "/blob/uploads/fav.webp");
    expect(injected).toContain(
      '<link rel="icon" href="/blob/uploads/fav.webp" type="image/webp" />',
    );
    expect(injected).toContain('<link rel="apple-touch-icon" href="/blob/uploads/fav.webp" />');
    expect(injected).not.toContain('href="data:,"');

    const desktopInjected = injectFaviconIntoAdminHtml(baseHtml, "/blob/uploads/fav.webp", {
      includeAppleTouchIcon: false,
    });
    expect(desktopInjected).toContain(
      '<link rel="icon" href="/blob/uploads/fav.webp" type="image/webp" />',
    );
    expect(desktopInjected).not.toContain("apple-touch-icon");

    const variants = {
      sm: "/blob/uploads/fav-32.webp",
      md: "/blob/uploads/fav-64.webp",
      apple: "/blob/uploads/fav-180.webp",
    };
    const multiDesktop = injectFaviconIntoAdminHtml(baseHtml, "/blob/uploads/fav-180.webp", {
      includeAppleTouchIcon: false,
      variants,
    });
    expect(multiDesktop).toContain(
      '<link rel="icon" href="/blob/uploads/fav-32.webp" sizes="32x32" type="image/webp" />',
    );
    expect(multiDesktop).toContain(
      '<link rel="icon" href="/blob/uploads/fav-64.webp" sizes="64x64" type="image/webp" />',
    );
    expect(multiDesktop).not.toContain("apple-touch-icon");

    const multiIos = injectFaviconIntoAdminHtml(baseHtml, "/blob/uploads/fav-180.webp", {
      includeAppleTouchIcon: true,
      variants,
    });
    expect(multiIos).toContain(
      '<link rel="icon" href="/blob/uploads/fav-32.webp" sizes="32x32" type="image/webp" />',
    );
    expect(multiIos).toContain(
      '<link rel="icon" href="/blob/uploads/fav-64.webp" sizes="64x64" type="image/webp" />',
    );
    expect(multiIos).toContain(
      '<link rel="apple-touch-icon" href="/blob/uploads/fav-180.webp" sizes="180x180" />',
    );

    const svgIgnored = injectFaviconIntoAdminHtml(baseHtml, "/blob/uploads/fav.svg", {
      includeAppleTouchIcon: true,
      variants,
    });
    expect(svgIgnored).toContain(
      '<link rel="icon" href="/blob/uploads/fav.svg" type="image/svg+xml" />',
    );
    expect(svgIgnored).not.toContain("fav-32.webp");
  });
});
