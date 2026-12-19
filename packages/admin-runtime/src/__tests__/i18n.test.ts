import { afterEach, describe, expect, test } from "bun:test";
import { ApiClientError, apiRequest } from "../lib/http.ts";
import {
  ensureAdminLocaleLoaded,
  getAdminLocale,
  setAdminLocale,
  useAdminI18n,
} from "../lib/i18n.ts";

describe("admin-runtime lazy i18n", () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  test("ensureAdminLocaleLoaded and setAdminLocale load active locale cleanly without key flash", async () => {
    await setAdminLocale("en");
    expect(getAdminLocale()).toBe("en");

    const { t, tryT } = useAdminI18n();
    expect(t("admin.dashboard")).toBe("Dashboard");
    expect(t("common.language")).toBe("Language");
    expect(t("common.save")).toBe("Save");
    expect(t("adminResource.advancedOptions")).toBe("Advanced options");
    expect(tryT("adminThemes.nonexistent_xyz")).toBeUndefined();

    await setAdminLocale("ja");
    expect(getAdminLocale()).toBe("ja");
    expect(t("admin.dashboard")).toBe("ダッシュボード");
    expect(t("common.language")).toBe("言語");
    expect(t("adminResource.advancedOptions")).toBe("詳細オプション");

    await ensureAdminLocaleLoaded("zh-CN");
    await setAdminLocale("zh-CN");
    expect(getAdminLocale()).toBe("zh-CN");
    expect(t("admin.dashboard")).toBe("概览");
    expect(t("adminResource.advancedOptions")).toBe("高级选项");
  });

  test("apiRequest lazily translates fallback server errors only on failed responses without message", async () => {
    await setAdminLocale("en");
    globalThis.fetch = (async () =>
      new Response("Bad Gateway", {
        status: 502,
        headers: { "content-type": "text/plain" },
      })) as unknown as typeof fetch;

    let caught: unknown;
    try {
      await apiRequest("/api/v1/admin/health");
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiClientError);
    const apiErr = caught as ApiClientError;
    expect(apiErr.status).toBe(502);
    expect(apiErr.code).toBe("INTERNAL_ERROR");
    expect(apiErr.message).toBe("Request failed (502)");
  });
});
