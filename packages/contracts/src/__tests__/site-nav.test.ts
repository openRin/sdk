import { describe, expect, test } from "bun:test";
import {
  isSafeNavHref,
  MAX_NAV_GROUP_CHILDREN,
  MAX_NAV_ICON_LENGTH,
  NAV_FOLD_DIVIDER_ID,
  normalizeNavPath,
  SiteNavItemConfigSchema,
  UpdateSiteSettingsSchema,
  v,
} from "../index.ts";

describe("site-nav helpers and schemas", () => {
  test("normalizeNavPath ensures leading slash and strips trailing slashes except root", () => {
    expect(normalizeNavPath("/")).toBe("/");
    expect(normalizeNavPath("")).toBe("/");
    expect(normalizeNavPath("///")).toBe("/");
    expect(normalizeNavPath("about")).toBe("/about");
    expect(normalizeNavPath("/about/")).toBe("/about");
    expect(normalizeNavPath("  /docs/guide///  ")).toBe("/docs/guide");
  });

  test("isSafeNavHref accepts safe internal and external URLs and rejects XSS schemes", () => {
    expect(isSafeNavHref("/")).toBe(true);
    expect(isSafeNavHref("/about")).toBe(true);
    expect(isSafeNavHref("/docs?tab=1#top")).toBe(true);
    expect(isSafeNavHref("https://example.com/path")).toBe(true);
    expect(isSafeNavHref("http://localhost:3000")).toBe(true);
    expect(isSafeNavHref("mailto:hi@example.com")).toBe(true);

    expect(isSafeNavHref("")).toBe(false);
    expect(isSafeNavHref("   ")).toBe(false);
    expect(isSafeNavHref("//evil.example/foo")).toBe(false);
    expect(isSafeNavHref("/\\evil.example")).toBe(false);
    expect(isSafeNavHref("javascript:alert(1)")).toBe(false);
    expect(isSafeNavHref("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeNavHref("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeNavHref("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeNavHref("mailto:")).toBe(false);
    expect(isSafeNavHref("/about\nLocation: https://evil.test")).toBe(false);
  });

  test("SiteNavItemConfigSchema & UpdateSiteSettingsSchema validate navigation arrays and null reset", () => {
    const valid = v.safeParse(SiteNavItemConfigSchema, {
      id: "home",
      kind: "builtin",
      target: "/",
      labels: { en: "Home" },
      visible: true,
    });
    expect(valid.success).toBe(true);

    const nullReset = v.safeParse(UpdateSiteSettingsSchema, { navigation: null });
    expect(nullReset.success).toBe(true);
    expect(nullReset.success && nullReset.output.navigation).toBeNull();

    const tooMany = Array.from({ length: 51 }, (_, i) => ({
      id: `item-${i}`,
      kind: "custom" as const,
      href: `/p-${i}`,
      label: `P ${i}`,
      visible: true,
    }));
    expect(v.safeParse(UpdateSiteSettingsSchema, { navigation: tooMany }).success).toBe(false);
  });

  test("SiteNavItemConfigSchema validates optional activeIcon with max length", () => {
    const valid = v.safeParse(SiteNavItemConfigSchema, {
      id: "builtin:/",
      kind: "builtin",
      target: "/",
      visible: true,
      icon: '  <svg viewBox="0 0 24 24"><path d="M0 0"/></svg>  ',
      activeIcon: '  <svg viewBox="0 0 24 24"><path fill="currentColor" d="M0 0"/></svg>  ',
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.output.icon).toBe('<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>');
      expect(valid.output.activeIcon).toBe(
        '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M0 0"/></svg>',
      );
    }

    const oversized = v.safeParse(SiteNavItemConfigSchema, {
      id: "builtin:/",
      kind: "builtin",
      target: "/",
      visible: true,
      icon: "<svg></svg>",
      activeIcon: "a".repeat(MAX_NAV_ICON_LENGTH + 1),
    });
    expect(oversized.success).toBe(false);
  });

  test("SiteNavItemConfigSchema validates group with leaf children and divider, rejects nested group/divider", () => {
    const groupRes = v.safeParse(SiteNavItemConfigSchema, {
      id: "group:more",
      kind: "group",
      label: "More",
      labels: { "zh-CN": "更多", en: "More" },
      visible: true,
      children: [
        { id: "builtin:/tags", kind: "builtin", target: "/tags", visible: true },
        { id: "custom:about", kind: "custom", href: "/about", label: "About", visible: true },
      ],
    });
    expect(groupRes.success).toBe(true);

    const dividerRes = v.safeParse(SiteNavItemConfigSchema, {
      id: NAV_FOLD_DIVIDER_ID,
      kind: "divider",
      visible: true,
    });
    expect(dividerRes.success).toBe(true);

    const nestedGroup = v.safeParse(SiteNavItemConfigSchema, {
      id: "group:outer",
      kind: "group",
      label: "Outer",
      visible: true,
      children: [{ id: "group:inner", kind: "group", label: "Inner", visible: true }],
    });
    expect(nestedGroup.success).toBe(false);

    const nestedDivider = v.safeParse(SiteNavItemConfigSchema, {
      id: "group:outer",
      kind: "group",
      label: "Outer",
      visible: true,
      children: [{ id: NAV_FOLD_DIVIDER_ID, kind: "divider", visible: true }],
    });
    expect(nestedDivider.success).toBe(false);

    const tooManyChildren = v.safeParse(SiteNavItemConfigSchema, {
      id: "group:big",
      kind: "group",
      label: "Big",
      visible: true,
      children: Array.from({ length: MAX_NAV_GROUP_CHILDREN + 1 }, (_, i) => ({
        id: `custom:${i}`,
        kind: "custom" as const,
        href: `/p-${i}`,
        label: `P ${i}`,
        visible: true,
      })),
    });
    expect(tooManyChildren.success).toBe(false);
  });
});
