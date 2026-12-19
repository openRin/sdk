import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  adminBootstrapState,
  clearCache,
  coreApi,
  formatIsoDate,
  formatIsoDateTime,
  resetAdminBootstrap,
  setAdminLocale,
} from "../index.ts";

const originalFetch = globalThis.fetch;

describe("admin-runtime timezone-aware date formatting", () => {
  beforeEach(() => {
    clearCache();
    resetAdminBootstrap();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetAdminBootstrap();
  });

  test("formats ISO and SQLite UTC timestamps using active bootstrap site timezone", () => {
    adminBootstrapState.site = {
      siteName: "Rin",
      siteFavicon: "",
      modules: {},
      cacheEpoch: 1,
      activeThemeId: "classic",
      timezone: "Asia/Shanghai",
    };

    expect(formatIsoDateTime("2026-12-19T16:30:00.000Z")).toBe("2026-12-20 00:30:00");
    expect(formatIsoDateTime("2026-12-19T16:30:00.000Z", { seconds: false })).toBe(
      "2026-12-20 00:30",
    );
    expect(formatIsoDate("2026-12-19T16:30:00.000Z")).toBe("2026-12-20");

    expect(formatIsoDateTime("2026-12-19 16:30:00", { seconds: false })).toBe("2026-12-20 00:30");
    expect(formatIsoDate("2026-12-19 16:30:00")).toBe("2026-12-20");

    // Explicit timezone option overrides bootstrap site timezone
    expect(
      formatIsoDateTime("2026-12-19T16:30:00.000Z", {
        timeZone: "America/New_York",
        seconds: false,
      }),
    ).toBe("2026-12-19 11:30");
    expect(formatIsoDate("2026-12-19T16:30:00.000Z", { timeZone: "America/New_York" })).toBe(
      "2026-12-19",
    );
  });

  test("falls back to DEFAULT_LOCALE_TIMEZONES when bootstrap site timezone is absent", async () => {
    await setAdminLocale("zh-CN");
    expect(formatIsoDateTime("2026-12-19T16:30:00.000Z", { seconds: false })).toBe(
      "2026-12-20 00:30",
    );
    expect(formatIsoDate("2026-12-19T16:30:00.000Z")).toBe("2026-12-20");

    await setAdminLocale("en");
    expect(formatIsoDateTime("2026-12-19T16:30:00.000Z", { seconds: false })).toBe(
      "2026-12-19 16:30",
    );
    expect(formatIsoDate("2026-12-19T16:30:00.000Z")).toBe("2026-12-19");
  });

  test("coreApi.updateSiteSettings keeps adminBootstrapState.site.timezone synced", async () => {
    adminBootstrapState.site = {
      siteName: "Rin",
      siteFavicon: "",
      modules: {},
      cacheEpoch: 1,
      activeThemeId: "classic",
      timezone: "UTC",
    };

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, cacheEpoch: 2 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    await coreApi.updateSiteSettings({
      i18n: {
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: true,
        timezone: "Asia/Tokyo",
      },
    });
    expect(adminBootstrapState.site?.timezone).toBe("Asia/Tokyo");
    expect(formatIsoDateTime("2026-12-19T15:30:00.000Z", { seconds: false })).toBe(
      "2026-12-20 00:30",
    );

    // Clearing to auto resolves default timezone for defaultLocale
    await coreApi.updateSiteSettings({
      i18n: {
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: true,
        timezone: "",
      },
    });
    expect(adminBootstrapState.site?.timezone).toBe("Asia/Shanghai");
  });
});
