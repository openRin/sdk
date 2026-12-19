import { describe, expect, test } from "bun:test";
import type { PublicSiteConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { defineTheme } from "@openrin/theme-sdk";
import { setWorkerAppConfig } from "../../runtime-config.ts";
import { handleSsrRequest } from "../../ssr/render-page.tsx";
import { invalidateIsolateCaches } from "../isolate-cache.ts";
import { loadRoute } from "../route-loader.ts";
import { SsrPluginHost } from "../ssr-kernel.ts";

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
});
