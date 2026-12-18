import { describe, expect, test } from "bun:test";
import {
  DEFAULT_LOCALE_TIMEZONES,
  I18nSettingsSchema,
  isValidTimeZone,
  resolveEffectiveTimeZone,
  v,
} from "../index.ts";

describe("site timezone helpers and schema", () => {
  test("validates IANA timezones and rejects invalid strings", () => {
    expect(isValidTimeZone("Asia/Shanghai")).toBe(true);
    expect(isValidTimeZone("Asia/Tokyo")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);

    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone("   ")).toBe(false);
    expect(isValidTimeZone("Invalid/Zone")).toBe(false);
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
  });

  test("resolves effective timezone with locale defaults and fallback", () => {
    expect(DEFAULT_LOCALE_TIMEZONES).toEqual({
      "zh-CN": "Asia/Shanghai",
      "zh-TW": "Asia/Taipei",
      ja: "Asia/Tokyo",
      en: "UTC",
    });
    expect(resolveEffectiveTimeZone(undefined, "zh-CN")).toBe("Asia/Shanghai");
    expect(resolveEffectiveTimeZone("", "zh-TW")).toBe("Asia/Taipei");
    expect(resolveEffectiveTimeZone("", "ja")).toBe("Asia/Tokyo");
    expect(resolveEffectiveTimeZone(undefined, "en")).toBe("UTC");
    expect(resolveEffectiveTimeZone("America/Los_Angeles", "zh-CN")).toBe("America/Los_Angeles");
    expect(resolveEffectiveTimeZone("Invalid/Zone", "zh-CN")).toBe("Asia/Shanghai");
  });

  test("I18nSettingsSchema allows omitted, empty (auto), or valid IANA timezone and rejects invalid", () => {
    const base = {
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN", "en"],
      showUntranslatedInList: true,
    };

    expect(v.safeParse(I18nSettingsSchema, base).success).toBe(true);
    expect(v.safeParse(I18nSettingsSchema, { ...base, timezone: "" }).success).toBe(true);
    expect(v.safeParse(I18nSettingsSchema, { ...base, timezone: "  " }).success).toBe(true);
    expect(v.safeParse(I18nSettingsSchema, { ...base, timezone: "Asia/Tokyo" }).success).toBe(true);
    expect(v.safeParse(I18nSettingsSchema, { ...base, timezone: "Invalid/Zone" }).success).toBe(
      false,
    );
  });
});
