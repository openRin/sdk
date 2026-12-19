import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildTimeZoneCatalog,
  filterTimeZoneEntries,
  formatUtcOffsetLabel,
  getAllIanaTimeZones,
  normalizeOffsetLabel,
  normalizeOffsetQuery,
  resolveCanonicalTimeZone,
} from "../admin/timezone-utils.ts";

describe("timezone-utils and TimezoneCombobox", () => {
  const fixedDate = new Date("2026-12-19T12:00:00.000Z");

  test("loads full IANA timezone catalog including UTC and extra valid zones", () => {
    const zones = getAllIanaTimeZones(["Asia/Shanghai", "Invalid/Zone"]);
    expect(zones).toContain("UTC");
    expect(zones).toContain("Asia/Shanghai");
    expect(zones).toContain("Asia/Tokyo");
    expect(zones).toContain("Europe/Berlin");
    expect(zones).toContain("America/New_York");
    expect(zones).not.toContain("Invalid/Zone");
    expect(zones.length).toBeGreaterThanOrEqual(50);
  });

  test("normalizes UTC offset labels and queries", () => {
    expect(normalizeOffsetLabel("GMT")).toBe("UTC");
    expect(normalizeOffsetLabel("GMT+0")).toBe("UTC");
    expect(normalizeOffsetLabel("GMT+08:00")).toBe("UTC+8");
    expect(normalizeOffsetLabel("GMT-05:30")).toBe("UTC-5:30");
    expect(normalizeOffsetLabel("GMT+8")).toBe("UTC+8");

    expect(normalizeOffsetQuery("utc+8")).toBe("UTC+8");
    expect(normalizeOffsetQuery("GMT+08:00")).toBe("UTC+8");
    expect(normalizeOffsetQuery("+8")).toBe("UTC+8");
    expect(normalizeOffsetQuery("-0530")).toBe("UTC-5:30");
    expect(normalizeOffsetQuery("utc")).toBe("UTC");
    expect(normalizeOffsetQuery("tokyo")).toBe("");

    expect(formatUtcOffsetLabel("UTC", fixedDate)).toBe("UTC");
    expect(formatUtcOffsetLabel("Asia/Shanghai", fixedDate)).toBe("UTC+8");
    expect(formatUtcOffsetLabel("Asia/Tokyo", fixedDate)).toBe("UTC+9");
    expect(formatUtcOffsetLabel("Asia/Kolkata", fixedDate)).toBe("UTC+5:30");
  });

  test("filters catalog by city, region, and UTC offset", () => {
    const catalog = buildTimeZoneCatalog(getAllIanaTimeZones(), fixedDate);

    expect(filterTimeZoneEntries(catalog, "shanghai").map((e) => e.value)).toContain(
      "Asia/Shanghai",
    );
    expect(filterTimeZoneEntries(catalog, "tokyo").map((e) => e.value)).toContain("Asia/Tokyo");
    expect(filterTimeZoneEntries(catalog, "europe/berlin").map((e) => e.value)[0]).toBe(
      "Europe/Berlin",
    );
    expect(filterTimeZoneEntries(catalog, "new york").map((e) => e.value)).toContain(
      "America/New_York",
    );

    const utcPlus8 = filterTimeZoneEntries(catalog, "utc+8").map((e) => e.value);
    expect(utcPlus8).toContain("Asia/Shanghai");
    expect(utcPlus8).toContain("Asia/Singapore");
    expect(utcPlus8).not.toContain("Asia/Tokyo");

    expect(filterTimeZoneEntries(catalog, "utc+5:30").map((e) => e.value)).toContain(
      "Asia/Kolkata",
    );
  });

  test("resolves canonical casing and rejects invalid IANA strings", () => {
    const catalog = buildTimeZoneCatalog(getAllIanaTimeZones(), fixedDate);
    expect(resolveCanonicalTimeZone("", catalog)).toBe("");
    expect(resolveCanonicalTimeZone("   ", catalog)).toBe("");
    expect(resolveCanonicalTimeZone("europe/berlin", catalog)).toBe("Europe/Berlin");
    expect(resolveCanonicalTimeZone("asia/shanghai", catalog)).toBe("Asia/Shanghai");
    expect(resolveCanonicalTimeZone("utc", catalog)).toBe("UTC");
    expect(resolveCanonicalTimeZone("Invalid/Zone", catalog)).toBeNull();
  });

  test("component and integration guards keep id, zero left borders, and formatIsoDate", () => {
    const generalSrc = readFileSync(
      resolve(import.meta.dir, "../admin/GeneralSettingsSection.vue"),
      "utf8",
    );
    expect(generalSrc).toContain("<TimezoneCombobox");
    expect(generalSrc).toContain('id="s-timezone"');
    expect(generalSrc).not.toContain("COMMON_TIMEZONES");

    const comboboxSrc = readFileSync(
      resolve(import.meta.dir, "../admin/TimezoneCombobox.vue"),
      "utf8",
    );
    const comboboxLess = readFileSync(
      resolve(import.meta.dir, "../admin/timezone-combobox.less"),
      "utf8",
    );
    expect(comboboxSrc).not.toMatch(/border-left|border-inline-start/);
    expect(comboboxLess).not.toMatch(/border-left|border-inline-start/);
    expect(comboboxSrc).not.toContain("<svg");
    expect(comboboxSrc).toContain('role="combobox"');
    expect(comboboxSrc).toContain('role="listbox"');

    const usersSrc = readFileSync(
      resolve(import.meta.dir, "../../../plugin-auth/src/admin/UsersPage.vue"),
      "utf8",
    );
    expect(usersSrc).toContain("formatIsoDate(u.createdAt)");
    expect(usersSrc).not.toContain("u.createdAt.slice(0, 10)");
  });
});
