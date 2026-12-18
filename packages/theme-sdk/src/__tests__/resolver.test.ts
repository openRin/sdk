import { describe, expect, test } from "bun:test";
import { buildPaginationHref } from "../index.ts";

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
