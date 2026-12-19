import { describe, expect, test } from "bun:test";
import type { FeatureManifest, ThemeMetadata } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { createPublicMetaApp } from "@openrin/server/meta";
import { defineTheme } from "@openrin/theme-sdk";
import { handleMetaRequest } from "../../handlers/meta.ts";
import {
  fetchSiteContextWithConfig,
  getWorkerAppConfig,
  loadActiveThemeFromConfig,
  loadFeatureManifestsFromConfig,
  loadThemeMetadataFromConfig,
  setWorkerAppConfig,
  type WorkerAppConfig,
} from "../../runtime-config.ts";

function captureConfig(): WorkerAppConfig | null {
  try {
    return getWorkerAppConfig();
  } catch {
    return null;
  }
}

describe("web-host lazy config loaders & async metaExtraRoutes", () => {
  test("lazily loads and caches active theme, themeMetadata, and featureManifests", async () => {
    const prev = captureConfig();
    try {
      let themeALoads = 0;
      let themeBLoads = 0;
      let metaLoads = 0;
      let manifestLoads = 0;

      const themeA = defineTheme({
        id: "theme-a",
        name: "Theme A",
        version: "1.0.0",
        description: "A",
        settingsSchema: [],
        Layout: ({ children }) => children,
        pages: { NotFound: ({ render }) => render.pathname },
      });
      const themeB = defineTheme({
        id: "theme-b",
        name: "Theme B",
        version: "1.0.0",
        description: "B",
        settingsSchema: [],
        Layout: ({ children }) => children,
        pages: { NotFound: ({ render }) => render.pathname },
      });
      const metaList: ThemeMetadata[] = [
        { id: "theme-a", name: "Theme A", description: "A", version: "1.0.0", settingsSchema: [] },
      ];
      const manifestList: FeatureManifest[] = [
        {
          id: "demo",
          name: "Demo",
          description: "Rich manifest",
          defaultEnabled: true,
          slots: [],
        },
      ];

      setWorkerAppConfig({
        themes: [
          {
            id: "theme-a",
            load: async () => {
              themeALoads++;
              return themeA;
            },
          },
          {
            id: "theme-b",
            load: async () => {
              themeBLoads++;
              return themeB;
            },
          },
        ],
        themeMetadata: [],
        loadThemeMetadata: async () => {
          metaLoads++;
          return metaList;
        },
        serverPlugins: [],
        ssrPlugins: [],
        featureManifests: [],
        loadFeatureManifests: async () => {
          manifestLoads++;
          return manifestList;
        },
        forcedModuleIds: [],
        aotDispatch: undefined,
        siteContextFetcher: async () => ({
          initialized: true,
          siteName: "Lazy Test",
          siteDescription: "",
          siteAvatar: "",
          activeThemeId: "theme-a",
          themeSettings: {},
          i18n: { defaultLocale: "en", enabledLocales: ["en"], showUntranslatedInList: true },
          modules: {},
          cacheEpoch: 1,
          pageSize: 10,
        }),
      });

      const loaded1 = await loadActiveThemeFromConfig("theme-a");
      const loaded2 = await loadActiveThemeFromConfig("theme-a");
      expect(loaded1).toBe(themeA);
      expect(loaded2).toBe(themeA);
      expect(themeALoads).toBe(1);
      expect(themeBLoads).toBe(0);

      const [m1, m2] = await Promise.all([
        loadThemeMetadataFromConfig(),
        loadThemeMetadataFromConfig(),
      ]);
      expect(m1).toEqual(metaList);
      expect(m2).toEqual(metaList);
      expect(metaLoads).toBe(1);

      const [f1, f2] = await Promise.all([
        loadFeatureManifestsFromConfig(),
        loadFeatureManifestsFromConfig(),
      ]);
      expect(f1).toEqual(manifestList);
      expect(f2).toEqual(manifestList);
      expect(manifestLoads).toBe(1);

      const site = await fetchSiteContextWithConfig({} as D1Database);
      expect(site.siteName).toBe("Lazy Test");
    } finally {
      if (prev) setWorkerAppConfig(prev);
    }
  });

  test("handleMetaRequest supports async metaExtraRoutes while sync createPublicMetaApp rejects them", async () => {
    const prev = captureConfig();
    try {
      expect(() =>
        createPublicMetaApp({
          extraRoutes: [async () => {}],
        }),
      ).toThrow(TypeError);

      let registered = 0;
      setWorkerAppConfig({
        themes: [],
        serverPlugins: [],
        ssrPlugins: [],
        featureManifests: [],
        forcedModuleIds: [],
        aotDispatch: undefined,
        hooks: {
          metaExtraRoutes: [
            async (app) => {
              registered++;
              app.get("/custom-feed.xml", (c) => c.text("<feed/>", 200));
            },
          ],
        },
      });

      const res = await handleMetaRequest(new Request("https://example.test/custom-feed.xml"), {
        DB: {} as D1Database,
      } as RinEnv);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("<feed/>");
      expect(registered).toBe(1);
    } finally {
      if (prev) setWorkerAppConfig(prev);
    }
  });
});
