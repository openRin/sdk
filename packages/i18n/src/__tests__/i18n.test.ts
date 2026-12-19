import { describe, expect, test } from "bun:test";
import { SUPPORTED_LOCALES } from "@openrin/contracts";
import { loadTranslator, loadTryTranslator } from "../async.ts";
import {
  buildLocalizedPath,
  createTranslator,
  DICTIONARIES,
  normalizeLocaleTag,
  registerTranslations,
  resolveLocaleFromPath,
  tryTranslate,
} from "../index.ts";
import { getCachedPublicTranslator, loadPublicTranslator } from "../public.ts";

describe("@openrin/i18n", () => {
  test("all dictionaries share identical top-level and nested keys", () => {
    const baseKeys = Object.keys(DICTIONARIES["zh-CN"]);
    for (const locale of SUPPORTED_LOCALES) {
      const dict = DICTIONARIES[locale];
      expect(Object.keys(dict)).toEqual(baseKeys);
      for (const section of baseKeys) {
        const expectedSectionKeys = Object.keys(
          DICTIONARIES["zh-CN"][section as keyof (typeof DICTIONARIES)["zh-CN"]],
        );
        const actualSectionKeys = Object.keys(dict[section as keyof typeof dict]);
        expect(actualSectionKeys).toEqual(expectedSectionKeys);
      }
    }
  });

  test("translator formats parameters cleanly and supports registerTranslations + tryTranslate", () => {
    registerTranslations("en", { custom: { greeting: "Hello {{name}}!" } });
    registerTranslations("zh-CN", { custom: { greeting: "你好 {{name}}！" } });
    const t = createTranslator("en");
    expect(t("entry.pageInfo", { page: 2, totalPages: 5 })).toBe("Page 2 of 5");
    expect(tryTranslate("en", "entry.pageInfo", { page: 2, totalPages: 5 })).toBe("Page 2 of 5");
    expect(tryTranslate("en", "custom.greeting", { name: "Rin" })).toBe("Hello Rin!");
    expect(tryTranslate("zh-CN", "custom.greeting", { name: "Rin" })).toBe("你好 Rin！");
    expect(tryTranslate("ja", "custom.greeting", { name: "Rin" })).toBe("你好 Rin！");
    expect(tryTranslate("en", "nonexistent.key")).toBeUndefined();
    expect(tryTranslate("en", "nodot")).toBeUndefined();
  });

  test("resolveLocaleFromPath handles prefix-except-default and case-insensitive segments", () => {
    const enabled = ["zh-CN", "en", "ja"] as const;
    expect(resolveLocaleFromPath("/post/hello", enabled, "zh-CN")).toEqual({
      locale: "zh-CN",
      strippedPath: "/post/hello",
      hasPrefix: false,
      isDefault: true,
    });

    expect(resolveLocaleFromPath("/en/post/hello", enabled, "zh-CN")).toEqual({
      locale: "en",
      strippedPath: "/post/hello",
      hasPrefix: true,
      isDefault: false,
    });

    expect(resolveLocaleFromPath("/en", enabled, "zh-CN")).toEqual({
      locale: "en",
      strippedPath: "/",
      hasPrefix: true,
      isDefault: false,
    });

    expect(resolveLocaleFromPath("/zh-cn/post/hello", enabled, "en")).toEqual({
      locale: "zh-CN",
      strippedPath: "/post/hello",
      hasPrefix: true,
      isDefault: false,
    });
  });

  test("disabled locale prefix is treated as normal path in default locale", () => {
    const res = resolveLocaleFromPath("/ja/post/hello", ["zh-CN", "en"], "zh-CN");
    expect(res.locale).toBe("zh-CN");
    expect(res.hasPrefix).toBe(false);
    expect(res.strippedPath).toBe("/ja/post/hello");
  });

  test("buildLocalizedPath builds clean default paths and prefixed secondary paths", () => {
    expect(buildLocalizedPath("/", "zh-CN", "zh-CN")).toBe("/");
    expect(buildLocalizedPath("/post/hello", "zh-CN", "zh-CN")).toBe("/post/hello");
    expect(buildLocalizedPath("/", "en", "zh-CN")).toBe("/en/");
    expect(buildLocalizedPath("/post/hello", "en", "zh-CN")).toBe("/en/post/hello");
    expect(buildLocalizedPath("/post/hello", "zh-TW", "en")).toBe("/zh-tw/post/hello");
    expect(normalizeLocaleTag("zh-tw")).toBe("zh-TW");
  });

  test("loadPublicTranslator loads public + SSR common keys and custom registrations without admin strings", async () => {
    registerTranslations("en", { blogCustom: { label: "Blog {{tag}}" } });
    registerTranslations("zh-CN", { blogCustom: { label: "博客 {{tag}}" } });

    const tEn = await loadPublicTranslator("en");
    expect(tEn("nav.home")).toBe("Home");
    expect(tEn("common.language")).toBe("Language");
    expect(tEn("common.darkMode")).toBe("Dark mode");
    expect(tEn("common.cancel")).toBe("Cancel");
    expect(tEn("common.copy")).toBe("Copy");
    expect(tEn("entry.pageInfo", { page: 1, totalPages: 3 })).toBe("Page 1 of 3");
    expect(tEn("blogCustom.label" as never, { tag: "Edge" })).toBe("Blog Edge");
    // Admin-only keys are intentionally omitted from the public SSR bundle.
    expect(tEn("admin.dashboard")).toBe("admin.dashboard");

    const tJa = await loadPublicTranslator("ja");
    expect(tJa("nav.home")).toBe("ホーム");
    expect(tJa("common.language")).toBe("言語");
    expect(tJa("blogCustom.label" as never, { tag: "Edge" })).toBe("博客 Edge");
    expect(getCachedPublicTranslator("ja")).toBe(tJa);
    expect(await loadPublicTranslator("ja")).toBe(tJa);
    expect(getCachedPublicTranslator("en")).toBe(tEn);
  });

  test("loadTryTranslator and loadTranslator resolve full dictionaries lazily", async () => {
    const tryEn = await loadTryTranslator("en");
    expect(tryEn("admin.dashboard")).toBe("Dashboard");
    expect(tryEn("common.save")).toBe("Save");
    expect(tryEn("common.language")).toBe("Language");
    expect(tryEn("missing.key")).toBeUndefined();

    const tZhTw = await loadTranslator("zh-TW");
    expect(tZhTw("admin.dashboard")).toBe("概覽");
    expect(tZhTw("common.cancel")).toBe("取消");
  });
});
