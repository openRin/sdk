import { describe, expect, test } from "bun:test";
import type { PublicSiteConfig } from "@openrin/contracts";
import { createTranslator } from "@openrin/i18n";
import { buildThemeLocaleLinks, buildThemeNavItems } from "../index.ts";

const BASE_SITE: PublicSiteConfig = {
  initialized: true,
  siteName: "Rin",
  siteDescription: "Desc",
  siteAvatar: "",
  activeThemeId: "classic",
  themeSettings: {},
  i18n: {
    defaultLocale: "zh-CN",
    enabledLocales: ["zh-CN", "en"],
    showUntranslatedInList: false,
  },
  modules: {
    tags: true,
    comments: true,
    search: true,
    moments: false,
    friends: true,
    analytics: true,
    "analytics-insights": true,
    "ai-summary": false,
    importer: true,
    notifications: true,
    mcp: true,
  },
  cacheEpoch: 1,
  pageSize: 10,
};

const PLUGIN_NAV = [
  { label: "Home", path: "/", activePatterns: [/^\/page\/\d+$/] },
  { label: "Tags", path: "/tags" },
  { label: "Friends", path: "/friends" },
];

describe("buildThemeNavItems", () => {
  test("falls back to plugin registration order and matches activePatterns when site.navigation is unset", () => {
    const nav = buildThemeNavItems(BASE_SITE, "en", "/friends", createTranslator("en"), PLUGIN_NAV);
    expect(nav).toEqual([
      { label: "Home", href: "/en/", active: false },
      { label: "Tags", href: "/en/tags", active: false },
      { label: "Friends", href: "/en/friends", active: true },
    ]);

    const page2Nav = buildThemeNavItems(
      BASE_SITE,
      "en",
      "/page/2",
      createTranslator("en"),
      PLUGIN_NAV,
    );
    expect(page2Nav.find((n) => n.href === "/en/")?.active).toBe(true);

    const links = buildThemeLocaleLinks(BASE_SITE, "en", "/friends");
    expect(links.find((l) => l.locale === "zh-CN")?.href).toBe("/friends");
    expect(links.find((l) => l.locale === "en")?.href).toBe("/en/friends");
  });

  test("applies reorder, hide, localized labels, custom links, XSS rejection, and new-plugin auto-append", () => {
    const configuredSite: PublicSiteConfig = {
      ...BASE_SITE,
      navigation: [
        {
          id: "nav-friends",
          kind: "builtin",
          target: "/friends",
          labels: { "zh-CN": "邻居", en: "Neighbors" },
          visible: true,
        },
        {
          id: "nav-home",
          kind: "builtin",
          target: "/",
          visible: true,
        },
        {
          id: "nav-tags",
          kind: "builtin",
          target: "/tags",
          visible: false,
        },
        {
          id: "custom-about",
          kind: "custom",
          href: "/about/",
          labels: { "zh-CN": "关于", en: "About" },
          visible: true,
          external: false,
        },
        {
          id: "custom-github",
          kind: "custom",
          href: "https://github.com/openRin",
          label: "GitHub",
          visible: true,
          external: true,
        },
        {
          id: "custom-xss-js",
          kind: "custom",
          href: "javascript:alert(1)",
          label: "Bad JS",
          visible: true,
        },
        {
          id: "custom-xss-proto",
          kind: "custom",
          href: "//evil.test/phish",
          label: "Bad Proto",
          visible: true,
        },
      ],
    };

    const pluginNavWithNew = [...PLUGIN_NAV, { id: "search", label: "Search", path: "/search" }];

    const enNav = buildThemeNavItems(
      configuredSite,
      "en",
      "/page/2",
      createTranslator("en"),
      pluginNavWithNew,
    );
    expect(enNav).toEqual([
      { label: "Neighbors", href: "/en/friends", active: false },
      { label: "Home", href: "/en/", active: true },
      { label: "About", href: "/en/about", active: false, external: false },
      { label: "GitHub", href: "https://github.com/openRin", active: false, external: true },
      { label: "Search", href: "/en/search", active: false },
    ]);

    const zhNav = buildThemeNavItems(
      configuredSite,
      "zh-CN",
      "/about/team",
      createTranslator("zh-CN"),
      pluginNavWithNew,
    );
    expect(zhNav.find((n) => n.href === "/about")).toEqual({
      label: "关于",
      href: "/about",
      active: true,
      external: false,
    });
    expect(zhNav.some((n) => n.href.includes("/tags"))).toBe(false);
  });
});
