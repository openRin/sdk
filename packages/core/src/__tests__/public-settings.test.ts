import { describe, expect, test } from "bun:test";
import { parseSiteSettingsRows, SETTING_KEYS } from "../settings.ts";

describe("parseSiteSettingsRows publicSettings", () => {
  test("collects non-core public plugin settings without duplicating built-in or theme keys", () => {
    const site = parseSiteSettingsRows([
      { key: SETTING_KEYS.SITE_NAME, valueJson: JSON.stringify("My Blog") },
      { key: `${SETTING_KEYS.THEME_SETTINGS_PREFIX}classic`, valueJson: JSON.stringify({ a: 1 }) },
      { key: "entries.config", valueJson: JSON.stringify({ permalinkFormat: "/posts/:slug" }) },
      { key: "custom.flag", valueJson: "true" },
      { key: "custom.broken", valueJson: "{not-json" },
    ]);

    expect(site.siteName).toBe("My Blog");
    expect(site.publicSettings).toEqual({
      "entries.config": { permalinkFormat: "/posts/:slug" },
      "custom.flag": true,
    });
    expect(site.publicSettings?.[SETTING_KEYS.SITE_NAME]).toBeUndefined();
    expect(site.publicSettings?.[`${SETTING_KEYS.THEME_SETTINGS_PREFIX}classic`]).toBeUndefined();
    expect(site.publicSettings?.["custom.broken"]).toBeUndefined();
  });

  test("omits publicSettings when only built-in settings are present", () => {
    const site = parseSiteSettingsRows([
      { key: SETTING_KEYS.SITE_NAME, valueJson: JSON.stringify("Rin") },
    ]);
    expect(site.publicSettings).toBeUndefined();
  });
});
