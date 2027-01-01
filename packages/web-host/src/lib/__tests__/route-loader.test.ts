import { afterEach, describe, expect, test } from "bun:test";
import type { PublicSiteConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { defineTheme } from "@openrin/theme-sdk";
import { setWorkerAppConfig } from "../../runtime-config.ts";
import { handleSsrRequest } from "../../ssr/render-page.tsx";
import { getFreshWarmSite, invalidateIsolateCaches } from "../isolate-cache.ts";
import { loadRoute, tryLoadRawPluginPage } from "../route-loader.ts";
import { getSsrPluginHost, SsrPluginHost } from "../ssr-kernel.ts";

function createTestSite(siteName: string): PublicSiteConfig {
  return {
    initialized: true,
    siteName,
    siteDescription: "Desc",
    siteAvatar: "",
    activeThemeId: "test-theme",
    themeSettings: {},
    i18n: {
      defaultLocale: "en",
      enabledLocales: ["en"],
      showUntranslatedInList: true,
    },
    modules: {},
    cacheEpoch: 1,
    pageSize: 10,
  };
}

const dummyTheme = defineTheme({
  id: "test-theme",
  name: "Test Theme",
  version: "1.0.0",
  description: "Test",
  settingsSchema: [],
  Layout: ({ children }) => children,
  pages: {
    NotFound: ({ render }) => render.pathname,
  },
});

const dummyDb = {
  withSession: () => dummyDb,
} as unknown as D1Database;

describe("loadRoute & handleSsrRequest preloadedSite option", () => {
  afterEach(() => {
    invalidateIsolateCaches();
  });

  test("skips fetchSiteContextWithConfig when preloadedSite is passed even with d1Bookmark", async () => {
    invalidateIsolateCaches();
    let fetchCount = 0;
    const fetchedSite = createTestSite("Fetched Site");
    const preloadedSite = createTestSite("Preloaded Site");

    setWorkerAppConfig({
      themes: [dummyTheme],
      themeMetadata: [
        {
          id: "test-theme",
          name: "Test Theme",
          version: "1.0.0",
          description: "Test",
          settingsSchema: [],
        },
      ],
      serverPlugins: [],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: undefined,
      siteContextFetcher: async () => {
        fetchCount++;
        return fetchedSite;
      },
    });

    const ssrHost = new SsrPluginHost([]);
    const workerEnv = { DB: dummyDb };

    try {
      const loadedWithPreload = await loadRoute(
        new URL("https://example.test/"),
        workerEnv,
        "bookmark-123",
        ssrHost,
        { preloadedSite },
      );
      expect(fetchCount).toBe(0);
      expect(loadedWithPreload.site.siteName).toBe("Preloaded Site");

      // Also works via handleSsrRequest with rin_d1_bm cookie
      const ssrRes = await handleSsrRequest(
        new Request("https://example.test/missing-page", {
          headers: { Cookie: "rin_d1_bm=bookmark-123" },
        }),
        { DB: dummyDb } as RinEnv,
        undefined,
        { preloadedSite },
      );
      expect(ssrRes.status).toBe(404);
      expect(fetchCount).toBe(0);

      // Without preloadedSite, fetcher is invoked as usual
      const loadedDefault = await loadRoute(
        new URL("https://example.test/"),
        workerEnv,
        "bookmark-123",
        ssrHost,
      );
      expect(fetchCount).toBe(1);
      expect(loadedDefault.site.siteName).toBe("Fetched Site");
    } finally {
      invalidateIsolateCaches();
    }
  });

  test("speculative 1-RTT cold & bookmarked load matches invariants in a single load call", async () => {
    invalidateIsolateCaches();
    let fetchCount = 0;
    const loadCalls: Array<{
      preloadedSite: unknown;
      siteHint: unknown;
      locale: string | undefined;
      dbRef: unknown;
    }> = [];
    const sessionDb = { withSession: () => sessionDb } as unknown as D1Database;
    const rootDb = {
      withSession: (bm: string) => (bm === "bm-1" ? sessionDb : rootDb),
    } as unknown as D1Database;
    const freshSite: PublicSiteConfig = {
      ...createTestSite("Fresh From Batch"),
      i18n: {
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: true,
      },
      modules: { home: true },
      cacheEpoch: 7,
      pageSize: 10,
    };

    setWorkerAppConfig({
      themes: [dummyTheme],
      themeMetadata: [
        {
          id: "test-theme",
          name: "Test Theme",
          version: "1.0.0",
          description: "Test",
          settingsSchema: [],
        },
      ],
      serverPlugins: [],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: undefined,
      siteContextFetcher: async () => {
        fetchCount++;
        return freshSite;
      },
    });

    const ssrHost = new SsrPluginHost([
      {
        id: "home",
        load: () => ({
          id: "home",
          inject: { required: ["ssr"] },
          apply(ctx) {
            const ssr = ctx.require("ssr");
            ctx.onDispose(
              ssr.addPage({
                id: "home",
                mode: "home",
                match: (path) => (path === "/" ? {} : null),
                async load(matchCtx) {
                  loadCalls.push({
                    preloadedSite: matchCtx.preloadedSite,
                    siteHint: matchCtx.siteHint,
                    locale: matchCtx.locale,
                    dbRef: matchCtx.db,
                  });
                  return {
                    data: { ok: true },
                    site: freshSite as unknown as Record<string, unknown>,
                  };
                },
                render: () => "ok",
              }),
            );
          },
        }),
      },
    ]);

    const loaded = await loadRoute(
      new URL("https://example.test/"),
      { DB: rootDb },
      "bm-1",
      ssrHost,
    );

    expect(fetchCount).toBe(0);
    expect(loadCalls).toHaveLength(1);
    expect(loadCalls[0]!.preloadedSite).toBeUndefined();
    expect(loadCalls[0]!.siteHint).toBeDefined();
    expect(loadCalls[0]!.dbRef).toBe(sessionDb);
    expect(loaded.site.siteName).toBe("Fresh From Batch");
    expect(loaded.mode).toBe("plugin");

    // Subsequent reconcile for same epoch returns sync false (no promise).
    expect(ssrHost.reconcile(freshSite.modules, freshSite.cacheEpoch)).toBe(false);
    // Empty slots share a single frozen result object.
    const emptyA = ssrHost.renderSlot("page:banner", {
      mode: "home",
      url: new URL("https://example.test/"),
      site: {},
      model: {},
      renderIsland: () => null,
      config: {},
    });
    const emptyB = ssrHost.renderSlot("footer:extra", {
      mode: "home",
      url: new URL("https://example.test/"),
      site: {},
      model: {},
      renderIsland: () => null,
      config: {},
    });
    expect(emptyA).toBe(emptyB);
    expect(Object.isFrozen(emptyA)).toBe(true);
  });

  test("speculative load falls back to 2-RTT reload on module, pageSize, or i18n invariant mismatch", async () => {
    invalidateIsolateCaches();
    const buildConfig = () => ({
      themes: [dummyTheme],
      themeMetadata: [
        {
          id: "test-theme",
          name: "Test Theme",
          version: "1.0.0",
          description: "Test",
          settingsSchema: [],
        },
      ],
      serverPlugins: [],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: undefined,
      siteContextFetcher: async () => {
        throw new Error("siteContextFetcher must not be called when page returns batch.site");
      },
    });
    setWorkerAppConfig(buildConfig());

    const runCase = async (mode: "home" | "entry", freshOverrides: Partial<PublicSiteConfig>) => {
      invalidateIsolateCaches();
      const sessionDb = { withSession: () => sessionDb } as unknown as D1Database;
      const rootDb = {
        withSession: (bm: string) => (bm === "bm-2" ? sessionDb : rootDb),
      } as unknown as D1Database;
      const freshSite: PublicSiteConfig = {
        ...createTestSite("Fresh"),
        i18n: {
          defaultLocale: "zh-CN",
          enabledLocales: ["zh-CN", "en"],
          showUntranslatedInList: true,
        },
        modules: { main: true, extra: false },
        cacheEpoch: 2,
        pageSize: 10,
        ...freshOverrides,
      };
      const calls: Array<{ preloaded: PublicSiteConfig | undefined; dbRef: unknown }> = [];
      const ssrHost = new SsrPluginHost([
        {
          id: "main",
          load: () => ({
            id: "main",
            inject: { required: ["ssr"] },
            apply(ctx) {
              ctx.onDispose(
                ctx.require("ssr").addPage({
                  id: "main-page",
                  mode,
                  match: (path) => (path === "/item" || path === "/en/item" ? {} : null),
                  async load(matchCtx) {
                    calls.push({
                      preloaded: matchCtx.preloadedSite as PublicSiteConfig | undefined,
                      dbRef: matchCtx.db,
                    });
                    return {
                      data: { call: calls.length },
                      site: freshSite as unknown as Record<string, unknown>,
                    };
                  },
                  render: () => "ok",
                }),
              );
            },
          }),
        },
        {
          id: "extra",
          defaultEnabled: false,
          load: () => ({ id: "extra", inject: { required: ["ssr"] }, apply() {} }),
        },
      ]);
      const loaded = await loadRoute(
        new URL("https://example.test/item"),
        { DB: rootDb },
        "bm-2",
        ssrHost,
      );
      return { calls, loaded, sessionDb };
    };

    // 1. Module toggle triggers 2-RTT fallback on same bookmarked session.
    const modCase = await runCase("home", { modules: { main: true, extra: true } });
    expect(modCase.calls).toHaveLength(2);
    expect(modCase.calls[0]!.preloaded).toBeUndefined();
    expect(modCase.calls[1]!.preloaded?.modules.extra).toBe(true);
    expect(modCase.calls[1]!.dbRef).toBe(modCase.sessionDb);

    // 2. pageSize mismatch triggers 2-RTT on list page, but NOT on entry detail page.
    const listPageSize = await runCase("home", { pageSize: 25 });
    expect(listPageSize.calls).toHaveLength(2);
    expect(listPageSize.calls[1]!.preloaded?.pageSize).toBe(25);
    const entryPageSize = await runCase("entry", { pageSize: 25 });
    expect(entryPageSize.calls).toHaveLength(1);

    // 3. i18n mismatches trigger 2-RTT fallback.
    const defaultLocaleCase = await runCase("home", {
      i18n: { defaultLocale: "en", enabledLocales: ["en"], showUntranslatedInList: true },
    });
    expect(defaultLocaleCase.calls).toHaveLength(2);
    const showUntranslatedCase = await runCase("home", {
      i18n: {
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: false,
      },
    });
    expect(showUntranslatedCase.calls).toHaveLength(2);
    const enabledLocalesCase = await runCase("home", {
      i18n: {
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN"],
        showUntranslatedInList: true,
      },
    });
    expect(enabledLocalesCase.calls).toHaveLength(2);
  });

  test("forwards execCtx from handleSsrRequest, loadRoute, and tryLoadRawPluginPage to def.load", async () => {
    invalidateIsolateCaches();
    const site = createTestSite("ExecCtx Site");
    const execCtx = {
      waitUntil() {},
      passThroughOnException() {},
    } as unknown as ExecutionContext;
    const seen: unknown[] = [];

    setWorkerAppConfig({
      themes: [dummyTheme],
      themeMetadata: [
        {
          id: "test-theme",
          name: "Test Theme",
          version: "1.0.0",
          description: "Test",
          settingsSchema: [],
        },
      ],
      serverPlugins: [],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: undefined,
      siteContextFetcher: async () => site,
    });

    const host = getSsrPluginHost();
    const ssr = host.kernel.services.get("ssr");
    if (!ssr) throw new Error("ssr service missing");
    const dispose = ssr.addPage({
      id: "exec-ctx-test-page",
      mode: "custom",
      match: (path) => (path === "/exec-ctx-check" ? {} : null),
      async load(matchCtx) {
        seen.push(matchCtx.execCtx);
        return {
          data: { ok: true },
          site: site as unknown as Record<string, unknown>,
          rawResponse: { body: "ok", contentType: "text/plain; charset=utf-8" },
        };
      },
      render: () => "ok",
    });

    try {
      // 1. Cold/speculative handleSsrRequest path
      const coldRes = await handleSsrRequest(
        new Request("https://example.test/exec-ctx-check"),
        { DB: dummyDb } as RinEnv,
        execCtx,
      );
      expect(coldRes.status).toBe(200);
      expect(seen[0]).toBe(execCtx);

      // 2. Preloaded/warm handleSsrRequest path
      const warmRes = await handleSsrRequest(
        new Request("https://example.test/exec-ctx-check"),
        { DB: dummyDb } as RinEnv,
        execCtx,
        { preloadedSite: site },
      );
      expect(warmRes.status).toBe(200);
      expect(seen[1]).toBe(execCtx);

      // 3. Direct loadRoute path with execCtx option
      const loaded = await loadRoute(
        new URL("https://example.test/exec-ctx-check"),
        { DB: dummyDb },
        undefined,
        host,
        { preloadedSite: site, execCtx },
      );
      expect(loaded.mode).toBe("plugin");
      expect(seen[2]).toBe(execCtx);

      // 4. tryLoadRawPluginPage path
      const rawHost = new SsrPluginHost([
        {
          id: "raw-exec",
          load: () => ({
            id: "raw-exec",
            inject: { required: ["ssr"] },
            apply(ctx) {
              ctx.onDispose(
                ctx.require("ssr").addPage({
                  id: "raw-exec-page",
                  match: (path) => (path === "/raw-exec" ? {} : null),
                  async load(matchCtx) {
                    seen.push(matchCtx.execCtx);
                    return {
                      data: null,
                      rawResponse: { body: "raw", contentType: "text/plain; charset=utf-8" },
                    };
                  },
                  render: () => "raw",
                }),
              );
            },
          }),
        },
      ]);
      const rawRes = await tryLoadRawPluginPage(
        new URL("https://example.test/raw-exec"),
        { DB: dummyDb },
        undefined,
        rawHost,
        execCtx,
      );
      expect(rawRes?.status).toBe(200);
      expect(seen[3]).toBe(execCtx);
      expect(seen).toHaveLength(4);
    } finally {
      dispose();
      invalidateIsolateCaches();
    }
  });

  test("cold-isolate rawResponse without site invokes def.load() exactly once and skips SITE_SQL when cacheControl is set", async () => {
    invalidateIsolateCaches();
    let fetchCount = 0;
    let loadCount = 0;
    const freshSite: PublicSiteConfig = {
      ...createTestSite("Shortlinks Site"),
      cacheEpoch: 9,
    };

    setWorkerAppConfig({
      themes: [dummyTheme],
      themeMetadata: [
        {
          id: "test-theme",
          name: "Test Theme",
          version: "1.0.0",
          description: "Test",
          settingsSchema: [],
        },
      ],
      serverPlugins: [],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: undefined,
      siteContextFetcher: async () => {
        fetchCount++;
        return freshSite;
      },
    });

    const host = getSsrPluginHost();
    const ssr = host.kernel.services.get("ssr");
    if (!ssr) throw new Error("ssr service missing");

    let currentCacheControl: string | undefined = "no-store";
    const dispose = ssr.addPage({
      id: "shortlink-redirect-test",
      mode: "custom",
      match: (path) => (path === "/go/abc" ? {} : null),
      async load() {
        loadCount++;
        return {
          data: { clicks: loadCount },
          rawResponse: {
            body: "",
            status: 302,
            contentType: "text/plain; charset=utf-8",
            headers: { Location: "https://target.example/abc" },
            ...(currentCacheControl ? { cacheControl: currentCacheControl } : {}),
          },
        };
      },
      render: () => "",
    });

    try {
      // 1. With rawResponse.cacheControl set: skips fetchSiteContextWithConfig and runs def.load() once.
      const resWithCacheControl = await handleSsrRequest(
        new Request("https://example.test/go/abc"),
        { DB: dummyDb } as RinEnv,
      );
      expect(resWithCacheControl.status).toBe(302);
      expect(resWithCacheControl.headers.get("Location")).toBe("https://target.example/abc");
      expect(resWithCacheControl.headers.get("Cache-Control")).toBe("no-store");
      expect(loadCount).toBe(1);
      expect(fetchCount).toBe(0);
      expect(getFreshWarmSite()).toBeNull();

      // Also verify direct loadRoute preserves LoadedRoute shape without hitting siteContextFetcher.
      const loadedDirect = await loadRoute(
        new URL("https://example.test/go/abc"),
        { DB: dummyDb },
        undefined,
        host,
      );
      expect(loadedDirect.mode).toBe("plugin");
      expect(loadCount).toBe(2);
      expect(fetchCount).toBe(0);
      expect(getFreshWarmSite()).toBeNull();

      // 2. Without rawResponse.cacheControl: fetches fresh site once for applyPublicPageHeaders, still runs def.load() once.
      invalidateIsolateCaches();
      loadCount = 0;
      fetchCount = 0;
      currentCacheControl = undefined;

      const resWithoutCacheControl = await handleSsrRequest(
        new Request("https://example.test/go/abc"),
        { DB: dummyDb } as RinEnv,
      );
      expect(resWithoutCacheControl.status).toBe(302);
      expect(resWithoutCacheControl.headers.get("Location")).toBe("https://target.example/abc");
      expect(resWithoutCacheControl.headers.get("Cache-Control")).toBe("no-cache");
      expect(resWithoutCacheControl.headers.get("ETag")).toBe('W/"rin-e9"');
      expect(resWithoutCacheControl.headers.get("X-Rin-Cache-Epoch")).toBe("9");
      expect(loadCount).toBe(1);
      expect(fetchCount).toBe(1);
      expect(getFreshWarmSite()?.cacheEpoch).toBe(9);
    } finally {
      dispose();
      invalidateIsolateCaches();
    }
  });

  test("cold-isolate rawResponse with site runs def.load() once even when speculative invariants fail", async () => {
    invalidateIsolateCaches();
    let fetchCount = 0;
    let loadCount = 0;
    const freshSite: PublicSiteConfig = {
      ...createTestSite("Mismatch Site"),
      i18n: {
        defaultLocale: "en",
        enabledLocales: ["en"],
        showUntranslatedInList: false,
      },
      modules: { main: true, extra: true },
      cacheEpoch: 12,
      pageSize: 25,
    };

    setWorkerAppConfig({
      themes: [dummyTheme],
      themeMetadata: [
        {
          id: "test-theme",
          name: "Test Theme",
          version: "1.0.0",
          description: "Test",
          settingsSchema: [],
        },
      ],
      serverPlugins: [],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: undefined,
      siteContextFetcher: async () => {
        fetchCount++;
        return freshSite;
      },
    });

    const ssrHost = new SsrPluginHost([
      {
        id: "main",
        load: () => ({
          id: "main",
          inject: { required: ["ssr"] },
          apply(ctx) {
            ctx.onDispose(
              ctx.require("ssr").addPage({
                id: "raw-with-site-mismatch",
                mode: "home",
                match: (path) => (path === "/feed.xml" ? {} : null),
                async load() {
                  loadCount++;
                  return {
                    data: { count: loadCount },
                    site: freshSite as unknown as Record<string, unknown>,
                    rawResponse: {
                      body: "<rss />",
                      contentType: "application/rss+xml; charset=utf-8",
                    },
                  };
                },
                render: () => "<rss />",
              }),
            );
          },
        }),
      },
      {
        id: "extra",
        defaultEnabled: false,
        load: () => ({ id: "extra", inject: { required: ["ssr"] }, apply() {} }),
      },
    ]);

    const loaded = await loadRoute(
      new URL("https://example.test/feed.xml"),
      { DB: dummyDb },
      undefined,
      ssrHost,
    );

    expect(loadCount).toBe(1);
    expect(fetchCount).toBe(0);
    expect(loaded.mode).toBe("plugin");
    expect(loaded.site.cacheEpoch).toBe(12);
    expect(getFreshWarmSite()?.cacheEpoch).toBe(12);
  });
});
