import { describe, expect, test } from "bun:test";
import {
  DEFAULT_LOCALE_TIMEZONES,
  formatDateInTimeZone,
  formatDateTimeInTimeZone,
  I18nSettingsSchema,
  isValidTimeZone,
  resolveEffectiveTimeZone,
  v,
} from "../index.ts";
import {
  formatDateInTimeZone as formatDateLite,
  formatDateTimeInTimeZone as formatDateTimeLite,
} from "../lite.ts";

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

  test("formats ISO and SQLite UTC timestamps in requested timezone and exports from lite", () => {
    expect(formatDateTimeLite).toBe(formatDateTimeInTimeZone);
    expect(formatDateLite).toBe(formatDateInTimeZone);

    expect(formatDateTimeInTimeZone("2026-12-19T16:30:00.000Z", "Asia/Shanghai")).toBe(
      "2026-12-20 00:30",
    );
    expect(
      formatDateTimeInTimeZone("2026-12-19T16:30:45.000Z", "Asia/Shanghai", { seconds: true }),
    ).toBe("2026-12-20 00:30:45");
    expect(formatDateInTimeZone("2026-12-19T16:30:00.000Z", "Asia/Shanghai")).toBe("2026-12-20");

    // SQLite space-separated UTC timestamp
    expect(formatDateTimeInTimeZone("2026-12-19 16:30:00", "Asia/Shanghai")).toBe(
      "2026-12-20 00:30",
    );
    expect(
      formatDateTimeInTimeZone("2026-12-19 16:30:45", "Asia/Shanghai", { seconds: true }),
    ).toBe("2026-12-20 00:30:45");
    expect(formatDateInTimeZone("2026-12-19 16:30:00", "Asia/Shanghai")).toBe("2026-12-20");

    // Midnight renders as 00:00 instead of 24:00
    expect(formatDateTimeInTimeZone("2026-12-19T16:00:00.000Z", "Asia/Shanghai")).toBe(
      "2026-12-20 00:00",
    );
    expect(formatDateTimeInTimeZone("2026-12-19T16:30:00.000Z", "America/New_York")).toBe(
      "2026-12-19 11:30",
    );
  });

  test("falls back gracefully on empty, invalid dates, or invalid timezones and handles >32 zones", () => {
    expect(formatDateTimeInTimeZone(null, "Asia/Shanghai")).toBe("");
    expect(formatDateTimeInTimeZone(undefined, "Asia/Shanghai")).toBe("");
    expect(formatDateTimeInTimeZone("", "Asia/Shanghai")).toBe("");
    expect(formatDateTimeInTimeZone("   ", "Asia/Shanghai")).toBe("");
    expect(formatDateInTimeZone(null, "Asia/Shanghai")).toBe("");
    expect(formatDateTimeInTimeZone("not-a-date", "Asia/Shanghai")).toBe("not-a-date");
    expect(formatDateInTimeZone("not-a-date", "Asia/Shanghai")).toBe("not-a-date");

    // Invalid timezone falls back to UTC
    expect(formatDateTimeInTimeZone("2026-12-19T16:30:00.000Z", "Invalid/Zone")).toBe(
      "2026-12-19 16:30",
    );
    expect(formatDateInTimeZone("2026-12-19T16:30:00.000Z", "Invalid/Zone")).toBe("2026-12-19");

    // Exercise LRU eviction (>32 distinct zone/precision cache keys)
    const zones = [
      "UTC",
      "Asia/Shanghai",
      "Asia/Tokyo",
      "Asia/Seoul",
      "Asia/Taipei",
      "Asia/Hong_Kong",
      "Asia/Singapore",
      "Asia/Bangkok",
      "Asia/Kolkata",
      "Asia/Dubai",
      "Europe/London",
      "Europe/Paris",
      "Europe/Berlin",
      "Europe/Madrid",
      "Europe/Rome",
      "Europe/Warsaw",
      "Europe/Athens",
      "Europe/Moscow",
      "America/New_York",
      "America/Chicago",
      "America/Denver",
      "America/Los_Angeles",
      "America/Toronto",
      "America/Sao_Paulo",
      "Australia/Sydney",
      "Pacific/Auckland",
      "Pacific/Honolulu",
      "Africa/Cairo",
      "Africa/Johannesburg",
      "Africa/Nairobi",
      "America/Mexico_City",
      "America/Bogota",
      "America/Lima",
      "America/Santiago",
    ];
    for (const tz of zones) {
      expect(formatDateTimeInTimeZone("2026-12-19T16:30:00.000Z", tz)).toMatch(
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
      );
    }
  });
});
