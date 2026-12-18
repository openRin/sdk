import { describe, expect, test } from "bun:test";
import type { AdminSettingsResponse } from "@openrin/contracts";
import {
  applySettingsToForm,
  buildSettingsUpdatePayload,
  createDefaultSettingsForm,
  snapshotSettingsForm,
} from "../lib/settings-form.ts";

function makeResponse(overrides: Partial<AdminSettingsResponse> = {}): AdminSettingsResponse {
  return {
    siteName: "Rin",
    siteDescription: "Edge blog",
    siteAvatar: "",
    siteFavicon: "",
    siteFooter: "",
    siteHead: "",
    pageSize: 10,
    i18n: {
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN", "en"],
      showUntranslatedInList: true,
    },
    activeThemeId: "classic",
    themeSettings: {},
    themes: [],
    modules: {},
    corsOrigins: [],
    navigation: null,
    builtinNavItems: [
      { target: "/", path: "/", labels: { en: "Home", "zh-CN": "首页" }, defaultLabel: "Home" },
    ],
    sections: {},
    ...overrides,
  };
}

describe("settings-form navigation handling", () => {
  test("includes navigation in apply, snapshot, and payload while excluding builtinNavItems", () => {
    const form = createDefaultSettingsForm();
    applySettingsToForm(
      form,
      makeResponse({
        navigation: [
          {
            id: "custom:1",
            kind: "custom",
            href: "/about",
            label: "About",
            labels: { "zh-CN": "关于" },
            visible: true,
          },
        ],
      }),
    );

    const before = snapshotSettingsForm(form);
    form.builtinNavItems = [
      ...form.builtinNavItems,
      { target: "/tags", path: "/tags", labels: { en: "Tags" }, defaultLabel: "Tags" },
    ];
    expect(snapshotSettingsForm(form)).toBe(before);

    const payload = buildSettingsUpdatePayload(form);
    expect("builtinNavItems" in payload).toBe(false);
    expect(payload.navigation).toEqual([
      {
        id: "custom:1",
        kind: "custom",
        href: "/about",
        label: "About",
        labels: { "zh-CN": "关于" },
        visible: true,
      },
    ]);

    form.navigation = null;
    expect(snapshotSettingsForm(form)).not.toBe(before);
    expect(buildSettingsUpdatePayload(form).navigation).toBeNull();
  });

  test("round-trips site timezone through apply, snapshot, and update payload", () => {
    const form = createDefaultSettingsForm();
    expect(form.timezone).toBe("");

    applySettingsToForm(
      form,
      makeResponse({
        i18n: {
          defaultLocale: "zh-CN",
          enabledLocales: ["zh-CN", "en"],
          showUntranslatedInList: true,
          timezone: "Asia/Tokyo",
        },
      }),
    );
    expect(form.timezone).toBe("Asia/Tokyo");
    const before = snapshotSettingsForm(form);
    expect(buildSettingsUpdatePayload(form).i18n?.timezone).toBe("Asia/Tokyo");

    form.timezone = "";
    expect(snapshotSettingsForm(form)).not.toBe(before);
    expect(buildSettingsUpdatePayload(form).i18n?.timezone).toBe("");
  });

  test("round-trips siteHead through apply, snapshot, and update payload", () => {
    const form = createDefaultSettingsForm();
    expect(form.siteHead).toBe("");

    const snippet = '<meta name="verify" content="123" />';
    applySettingsToForm(form, makeResponse({ siteHead: snippet }));
    expect(form.siteHead).toBe(snippet);
    const before = snapshotSettingsForm(form);
    expect(buildSettingsUpdatePayload(form).siteHead).toBe(snippet);

    form.siteHead = `${snippet}\n<style>body{}</style>`;
    expect(snapshotSettingsForm(form)).not.toBe(before);
    expect(buildSettingsUpdatePayload(form).siteHead).toBe(`${snippet}\n<style>body{}</style>`);
  });
});
