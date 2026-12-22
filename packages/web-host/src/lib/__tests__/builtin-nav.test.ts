import { describe, expect, test } from "bun:test";
import { type PublicSiteConfig, SUPPORTED_LOCALES } from "@openrin/contracts";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { createFieldTraceProxy } from "@openrin/server/input-provenance";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";
import { setWorkerAppConfig } from "../../runtime-config.ts";
import { buildRenderContextFromSite, resolveBuiltinNavItems } from "../render-context.ts";
import { SsrPluginHost } from "../ssr-kernel.ts";

describe("resolveBuiltinNavItems", () => {
  test("reconciles enabled SSR plugins and resolves localized labels in order", async () => {
    const entriesPlugin = defineSsrPlugin({
      id: "entries",
      inject: ["ssr"],
      apply(ctx) {
        const ssr = ctx.require("ssr");
        ctx.onDispose(
          ssr.addNavItem(
            (site) => {
              const s = site as unknown as ThemeSiteViewModel;
              return { label: s.t("nav.home"), path: "/" };
            },
            { order: 1 },
          ),
        );
      },
    });
    const tagsPlugin = defineSsrPlugin({
      id: "tags",
      inject: ["ssr"],
      apply(ctx) {
        const ssr = ctx.require("ssr");
        ctx.onDispose(
          ssr.addNavItem(
            (site) => {
              const s = site as unknown as ThemeSiteViewModel;
              const label = s.locale === "zh-CN" ? "标签" : `Tags (${s.locale})`;
              return { id: "tags-nav", label, path: "/tags/" };
            },
            { order: 10 },
          ),
        );
      },
    });
    const momentsPlugin = defineSsrPlugin({
      id: "moments",
      inject: ["ssr"],
      apply(ctx) {
        const ssr = ctx.require("ssr");
        ctx.onDispose(
          ssr.addNavItem(
            (site) => {
              const s = site as unknown as ThemeSiteViewModel;
              return { label: `Moments (${s.locale})`, path: "/moments" };
            },
            { order: 20 },
          ),
        );
      },
    });

    const ssrPlugins = [
      { id: "entries", load: () => entriesPlugin, defaultEnabled: true },
      { id: "tags", load: () => tagsPlugin, defaultEnabled: true },
      { id: "moments", load: () => momentsPlugin, defaultEnabled: true },
    ];

    setWorkerAppConfig({
      themes: [],
      themeMetadata: [],
      serverPlugins: [],
      ssrPlugins,
      featureManifests: [],
      forcedModuleIds: ["entries"],
      aotDispatch: undefined,
    });

    const ssrHost = new SsrPluginHost(ssrPlugins);
    const site: PublicSiteConfig = {
      initialized: true,
      siteName: "Rin",
      siteDescription: "Desc",
      siteAvatar: "",
      activeThemeId: "classic",
      themeSettings: {},
      i18n: {
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: true,
      },
      modules: {
        entries: true,
        tags: true,
        moments: false,
      },
      cacheEpoch: 2,
      pageSize: 10,
    };

    const items = await resolveBuiltinNavItems(site, {}, ssrHost);
    expect(items.map((item) => item.target)).toEqual(["/", "tags-nav"]);
    expect(items[0]?.path).toBe("/");
    expect(items[1]?.path).toBe("/tags");
    for (const loc of SUPPORTED_LOCALES) {
      expect(items[0]?.labels[loc]).toBeTruthy();
      expect(items[1]?.labels[loc]).toBeTruthy();
    }
    expect(items[0]?.defaultLabel).toBe(items[0]?.labels["zh-CN"]);
    expect(items[1]?.defaultLabel).toBe(items[1]?.labels["zh-CN"]);
  });

  test("forwards publicSettings to addNavItem in both resolveBuiltinNavItems and buildRenderContextFromSite", async () => {
    const gatedPlugin = defineSsrPlugin({
      id: "downloads",
      inject: ["ssr"],
      apply(ctx) {
        const ssr = ctx.require("ssr");
        ctx.onDispose(
          ssr.addNavItem(
            (site) => {
              const s = site as unknown as ThemeSiteViewModel;
              const cfg = s.publicSettings?.["downloads.settings"] as
                | { showPublicPage?: boolean }
                | undefined;
              if (cfg?.showPublicPage !== true) return null;
              return { id: "downloads", label: "Downloads", path: "/downloads" };
            },
            { order: 37 },
          ),
        );
      },
    });

    const ssrPlugins = [{ id: "downloads", load: () => gatedPlugin, defaultEnabled: true }];
    setWorkerAppConfig({
      themes: [
        {
          id: "classic",
          load: async () => ({ id: "classic", name: "Classic", settingsSchema: [] }) as never,
        },
      ],
      themeMetadata: [{ id: "classic", name: "Classic" } as never],
      serverPlugins: [],
      ssrPlugins,
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: undefined,
    });

    const ssrHost = new SsrPluginHost(ssrPlugins);
    const baseSite: PublicSiteConfig = {
      initialized: true,
      siteName: "Rin",
      siteDescription: "Desc",
      siteAvatar: "",
      activeThemeId: "classic",
      themeSettings: {},
      i18n: {
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: true,
      },
      modules: { downloads: true },
      cacheEpoch: 1,
      pageSize: 10,
    };

    // 1. Disabled/unset -> omitted from nav & traces site:publicSettings
    const offDeps = new Set<string>();
    const offCtx = await buildRenderContextFromSite(
      "/",
      createFieldTraceProxy(baseSite, "site", offDeps),
      {},
      ssrHost,
      true,
    );
    expect(offCtx.siteViewModel.navItems).toEqual([]);
    expect(offDeps.has("site:publicSettings")).toBe(true);
    expect(await resolveBuiltinNavItems(baseSite, {}, ssrHost)).toEqual([]);

    // 2. Enabled via publicSettings -> included in both public navItems & admin builtinNavItems
    const enabledSite: PublicSiteConfig = {
      ...baseSite,
      publicSettings: {
        "downloads.settings": { showPublicPage: true },
      },
    };
    const onDeps = new Set<string>();
    const onCtx = await buildRenderContextFromSite(
      "/",
      createFieldTraceProxy(enabledSite, "site", onDeps),
      {},
      ssrHost,
      true,
    );
    expect(onCtx.siteViewModel.navItems.map((i) => i.href)).toEqual(["/downloads"]);
    expect(onDeps.has("site:publicSettings.downloads.settings.showPublicPage")).toBe(true);

    const adminBuiltins = await resolveBuiltinNavItems(enabledSite, {}, ssrHost);
    expect(adminBuiltins.map((i) => i.target)).toEqual(["downloads"]);
  });
});
