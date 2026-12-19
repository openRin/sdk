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

  test("normalizes siteFaviconVariants and siteAvatarVariants safely and excludes them from publicSettings", () => {
    const oversized = `https://example.com/${"a".repeat(520)}.webp`;
    const site = parseSiteSettingsRows([
      { key: SETTING_KEYS.SITE_FAVICON, valueJson: JSON.stringify("/blob/fav-180.webp") },
      {
        key: SETTING_KEYS.SITE_FAVICON_VARIANTS,
        valueJson: JSON.stringify({
          sm: " /blob/fav-32.webp ",
          md: "/blob/fav-64.webp",
          apple: oversized,
        }),
      },
      { key: SETTING_KEYS.SITE_AVATAR, valueJson: JSON.stringify("/blob/avatar-128.webp") },
      {
        key: SETTING_KEYS.SITE_AVATAR_VARIANTS,
        valueJson: JSON.stringify({ sm: "/blob/avatar-64.webp", md: 42 }),
      },
    ]);

    expect(site.siteFaviconVariants).toEqual({
      sm: "/blob/fav-32.webp",
      md: "/blob/fav-64.webp",
    });
    expect(site.siteAvatarVariants).toEqual({ sm: "/blob/avatar-64.webp" });
    expect(site.publicSettings).toBeUndefined();

    const cleared = parseSiteSettingsRows([
      { key: SETTING_KEYS.SITE_FAVICON, valueJson: JSON.stringify("") },
      {
        key: SETTING_KEYS.SITE_FAVICON_VARIANTS,
        valueJson: JSON.stringify({ sm: "/blob/stale-32.webp" }),
      },
      { key: SETTING_KEYS.SITE_AVATAR, valueJson: JSON.stringify("") },
      {
        key: SETTING_KEYS.SITE_AVATAR_VARIANTS,
        valueJson: JSON.stringify({ sm: "/blob/stale-avatar.webp" }),
      },
    ]);
    expect(cleared.siteFaviconVariants).toEqual({});
    expect(cleared.siteAvatarVariants).toEqual({});
  });

  test("defaults site.blurhash_enabled to true and respects false override", () => {
    const defaults = parseSiteSettingsRows([]);
    expect(defaults.blurhashEnabled).toBe(true);

    const disabled = parseSiteSettingsRows([
      { key: SETTING_KEYS.SITE_BLURHASH_ENABLED, valueJson: JSON.stringify(false) },
    ]);
    expect(disabled.blurhashEnabled).toBe(false);
    expect(disabled.publicSettings).toBeUndefined();

    const invalid = parseSiteSettingsRows([
      { key: SETTING_KEYS.SITE_BLURHASH_ENABLED, valueJson: JSON.stringify("nope") },
    ]);
    expect(invalid.blurhashEnabled).toBe(true);
  });
});
