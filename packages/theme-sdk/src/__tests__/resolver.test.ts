import { describe, expect, test } from "bun:test";
import type { PublicSiteConfig } from "@openrin/contracts";
import { createTranslator } from "@openrin/i18n";
import { buildPaginationHref, buildThemeNavItems } from "../index.ts";

describe("buildPaginationHref", () => {
  test("formats root pagination for default and non-default locales", () => {
    expect(buildPaginationHref(1, { locale: "zh-CN", defaultLocale: "zh-CN" })).toBe("/");
    expect(buildPaginationHref(2, { locale: "zh-CN", defaultLocale: "zh-CN" })).toBe("/page/2");
    expect(buildPaginationHref(1, { locale: "en", defaultLocale: "zh-CN" })).toBe("/en/");
    expect(buildPaginationHref(3, { locale: "en", defaultLocale: "zh-CN" })).toBe("/en/page/3");
  });

  test("normalizes basePath slashes and builds nested pagination paths", () => {
    expect(
      buildPaginationHref(1, { basePath: "/tags/news/", locale: "en", defaultLocale: "en" }),
    ).toBe("/tags/news");
    expect(
      buildPaginationHref(2, { basePath: "/tags/news/", locale: "en", defaultLocale: "en" }),
    ).toBe("/tags/news/page/2");
    expect(
      buildPaginationHref(4, { basePath: "///moments///", locale: "ja", defaultLocale: "en" }),
    ).toBe("/ja/moments/page/4");
    expect(
      buildPaginationHref(1, { basePath: "///", locale: "zh-TW", defaultLocale: "zh-CN" }),
    ).toBe("/zh-tw/");
    expect(
      buildPaginationHref(2, { basePath: "tags//typescript", locale: "en", defaultLocale: "en" }),
    ).toBe("/tags/typescript/page/2");
  });

  test("clamps invalid, zero, negative, and fractional page numbers", () => {
    expect(buildPaginationHref(0, { locale: "en", defaultLocale: "en" })).toBe("/");
    expect(
      buildPaginationHref(-5, { basePath: "/moments", locale: "en", defaultLocale: "en" }),
    ).toBe("/moments");
    expect(buildPaginationHref(2.9, { locale: "en", defaultLocale: "en" })).toBe("/page/2");
    expect(buildPaginationHref(Number.NaN, { locale: "en", defaultLocale: "en" })).toBe("/");
    expect(
      buildPaginationHref(Number.POSITIVE_INFINITY, { locale: "ja", defaultLocale: "en" }),
    ).toBe("/ja/");
  });
});

describe("buildThemeNavItems icons & tooltips", () => {
  const baseSite: PublicSiteConfig = {
    initialized: true,
    siteName: "Rin",
    siteDescription: "Desc",
    siteAvatar: "",
    activeThemeId: "classic",
    themeSettings: {},
    i18n: {
      defaultLocale: "en",
      enabledLocales: ["en", "zh-CN"],
      showUntranslatedInList: false,
    },
    modules: {},
    cacheEpoch: 1,
    pageSize: 10,
  };

  test("maps iconSvg, iconUrl, iconOnly and auto-populates tooltip from label when iconOnly is true", () => {
    const svg = '<svg viewBox="0 0 24 24"><path d="M12 2L2 22h20z"/></svg>';
    const site: PublicSiteConfig = {
      ...baseSite,
      navigation: [
        {
          id: "builtin:/",
          kind: "builtin",
          target: "/",
          visible: true,
          icon: svg,
          iconOnly: true,
        },
        {
          id: "custom:gh",
          kind: "custom",
          href: "https://github.com/openRin",
          label: "GitHub",
          visible: true,
          external: true,
          icon: "https://example.com/github.png",
          iconOnly: true,
          tooltip: "OpenRin on GitHub",
        },
        {
          id: "custom:about",
          kind: "custom",
          href: "/about",
          label: "About",
          visible: true,
          icon: "/blob/about.svg",
          tooltip: "About this site",
        },
        {
          id: "custom:no-icon",
          kind: "custom",
          href: "/notes",
          label: "Notes",
          visible: true,
          icon: "javascript:alert(1)",
          iconOnly: true,
        },
      ],
    };

    const items = buildThemeNavItems(site, "en", "/", createTranslator("en"), [
      { label: "Home", path: "/" },
    ]);

    expect(items).toEqual([
      {
        label: "Home",
        href: "/",
        active: true,
        iconSvg: svg,
        iconOnly: true,
        tooltip: "Home",
      },
      {
        label: "GitHub",
        href: "https://github.com/openRin",
        active: false,
        external: true,
        iconUrl: "https://example.com/github.png",
        iconOnly: true,
        tooltip: "OpenRin on GitHub",
      },
      {
        label: "About",
        href: "/about",
        active: false,
        external: false,
        iconUrl: "/blob/about.svg",
        tooltip: "About this site",
      },
      {
        label: "Notes",
        href: "/notes",
        active: false,
        external: false,
      },
    ]);
  });

  test("resolves activeIcon for active vs inactive items and omits activeIcon when icon is missing or invalid", () => {
    const outlineSvg = '<svg viewBox="0 0 24 24"><path d="M1 1"/></svg>';
    const filledSvg = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M2 2"/></svg>';
    const site: PublicSiteConfig = {
      ...baseSite,
      navigation: [
        {
          id: "builtin:/",
          kind: "builtin",
          target: "/",
          visible: true,
          icon: outlineSvg,
          activeIcon: filledSvg,
        },
        {
          id: "custom:about",
          kind: "custom",
          href: "/about",
          label: "About",
          visible: true,
          icon: "/blob/about-line.svg",
          activeIcon: "/blob/about-fill.svg",
        },
        {
          id: "custom:orphan-active",
          kind: "custom",
          href: "/orphan",
          label: "Orphan",
          visible: true,
          activeIcon: filledSvg,
        },
        {
          id: "custom:bad-active",
          kind: "custom",
          href: "/bad",
          label: "Bad",
          visible: true,
          icon: outlineSvg,
          activeIcon: "javascript:alert(1)",
        },
      ],
    };

    const items = buildThemeNavItems(site, "en", "/", createTranslator("en"), [
      { label: "Home", path: "/" },
    ]);

    expect(items).toEqual([
      {
        label: "Home",
        href: "/",
        active: true,
        iconSvg: filledSvg,
        activeIconSvg: filledSvg,
      },
      {
        label: "About",
        href: "/about",
        active: false,
        external: false,
        iconUrl: "/blob/about-line.svg",
        activeIconUrl: "/blob/about-fill.svg",
      },
      {
        label: "Orphan",
        href: "/orphan",
        active: false,
        external: false,
      },
      {
        label: "Bad",
        href: "/bad",
        active: false,
        external: false,
        iconSvg: outlineSvg,
      },
    ]);
  });
});
