import { describe, expect, test } from "bun:test";
import type { PublicSiteConfig } from "@openrin/contracts/lite";
import { getWorkerAppConfig, setWorkerAppConfig } from "../../runtime-config.ts";
import { buildRenderContextFromSite } from "../render-context.ts";
import { getSsrPluginHost } from "../ssr-kernel.ts";

function makeSite(overrides: Partial<PublicSiteConfig> = {}): PublicSiteConfig {
  return {
    initialized: true,
    siteName: "Rin",
    siteDescription: "",
    siteAvatar: "",
    activeThemeId: "classic",
    themeSettings: {},
    i18n: { defaultLocale: "en", enabledLocales: ["en"], showUntranslatedInList: true },
    modules: {},
    cacheEpoch: 1,
    pageSize: 10,
    ...overrides,
  };
}

describe("buildRenderContextFromSite blurhashEnabled", () => {
  test("defaults blurhashEnabled to true and propagates false override", async () => {
    const prev = (() => {
      try {
        return getWorkerAppConfig();
      } catch {
        return null;
      }
    })();

    try {
      setWorkerAppConfig({
        themes: [
          {
            id: "classic",
            name: "Classic",
            version: "1.0.0",
            description: "Test theme",
            settingsSchema: [],
            Layout: () => "",
            pages: { NotFound: () => "" },
          },
        ],
        serverPlugins: [],
        ssrPlugins: [],
        featureManifests: [],
        forcedModuleIds: [],
        aotDispatch: undefined,
      });

      const host = getSsrPluginHost();
      const defaultCtx = await buildRenderContextFromSite("/", makeSite(), {}, host, true);
      expect(defaultCtx.siteViewModel.blurhashEnabled).toBe(true);

      const disabledCtx = await buildRenderContextFromSite(
        "/",
        makeSite({ blurhashEnabled: false }),
        {},
        host,
        true,
      );
      expect(disabledCtx.siteViewModel.blurhashEnabled).toBe(false);
    } finally {
      if (prev) setWorkerAppConfig(prev);
    }
  });
});
