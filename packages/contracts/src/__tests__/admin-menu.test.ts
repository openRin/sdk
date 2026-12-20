import { describe, expect, test } from "bun:test";
import {
  AdminMenuItemConfigSchema,
  LOCKED_ADMIN_MENU_ITEM_IDS,
  MAX_ADMIN_MENU_GROUP_CHILDREN,
  MAX_ADMIN_MENU_ITEMS,
  UpdateSiteSettingsSchema,
  v,
} from "../index.ts";

describe("admin-menu schemas", () => {
  test("validates leaf items, groups with localized labels, and collapsed flag", () => {
    const leaf = v.safeParse(AdminMenuItemConfigSchema, {
      id: "entries",
      kind: "item",
      visible: true,
    });
    expect(leaf.success).toBe(true);

    const group = v.safeParse(AdminMenuItemConfigSchema, {
      id: "group:content",
      kind: "group",
      label: "内容工具",
      labels: { en: "Content Tools" },
      visible: true,
      collapsed: true,
      children: [{ id: "entries", kind: "item", visible: true }],
    });
    expect(group.success).toBe(true);
    expect(LOCKED_ADMIN_MENU_ITEM_IDS).toContain("settings");
  });

  test("rejects invalid kinds and enforces max lengths", () => {
    expect(
      v.safeParse(AdminMenuItemConfigSchema, { id: "x", kind: "divider", visible: true }).success,
    ).toBe(false);
    expect(
      v.safeParse(AdminMenuItemConfigSchema, { id: "   ", kind: "item", visible: true }).success,
    ).toBe(false);

    const tooManyChildren = Array.from({ length: MAX_ADMIN_MENU_GROUP_CHILDREN + 1 }, (_, i) => ({
      id: `item-${i}`,
      kind: "item",
      visible: true,
    }));
    expect(
      v.safeParse(AdminMenuItemConfigSchema, {
        id: "group:big",
        kind: "group",
        label: "Big",
        visible: true,
        children: tooManyChildren,
      }).success,
    ).toBe(false);

    const tooManyItems = Array.from({ length: MAX_ADMIN_MENU_ITEMS + 1 }, (_, i) => ({
      id: `item-${i}`,
      kind: "item",
      visible: true,
    }));
    expect(v.safeParse(UpdateSiteSettingsSchema, { adminMenu: tooManyItems }).success).toBe(false);
  });

  test("UpdateSiteSettingsSchema accepts null reset", () => {
    const reset = v.safeParse(UpdateSiteSettingsSchema, { adminMenu: null });
    expect(reset.success).toBe(true);
    expect(reset.success && reset.output.adminMenu).toBeNull();
  });
});
