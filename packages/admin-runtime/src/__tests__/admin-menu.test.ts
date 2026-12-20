import { describe, expect, test } from "bun:test";
import type { AdminMenuItemConfig } from "@openrin/contracts";
import {
  buildAdminSidebarGroups,
  cloneAdminMenu,
  resolveAdminMenuGroupLabel,
} from "../lib/admin-menu.ts";

const SAMPLE_ITEMS = [
  { id: "dashboard", section: "overview", order: 1, pluginId: "admin-console" },
  { id: "entries", section: "content", order: 10, pluginId: "entries" },
  { id: "media", section: "content", order: 20, pluginId: "media" },
  { id: "guestbook", section: "content", order: 30, pluginId: "guestbook" },
  { id: "polls", section: "content", order: 40, pluginId: "polls" },
  { id: "settings", section: "system", order: 40, pluginId: "admin-console" },
];

const isExternal = (pluginId: string) => pluginId === "guestbook" || pluginId === "polls";

describe("admin-menu runtime helpers", () => {
  test("falls back to default 3-group layout when customMenu is null", () => {
    const groups = buildAdminSidebarGroups(SAMPLE_ITEMS, isExternal, null, "zh-CN", "zh-CN");
    expect(groups.map((g) => g.id)).toEqual(["core", "plugins", "system"]);
    expect(groups[0]?.items.map((i) => i.id)).toEqual(["dashboard", "entries", "media"]);
    expect(groups[1]?.items.map((i) => i.id)).toEqual(["guestbook", "polls"]);
    expect(groups[2]?.items.map((i) => i.id)).toEqual(["settings"]);
  });

  test("renders flat segments and collapsible custom folders, appends newly installed plugins", () => {
    const custom: AdminMenuItemConfig[] = [
      { id: "dashboard", kind: "item", visible: true },
      { id: "media", kind: "item", visible: false },
      {
        id: "group:engage",
        kind: "group",
        label: "互动",
        labels: { en: "Engagement" },
        visible: true,
        collapsed: true,
        children: [{ id: "guestbook", kind: "item", visible: true }],
      },
      { id: "entries", kind: "item", visible: true },
    ];

    const groups = buildAdminSidebarGroups(SAMPLE_ITEMS, isExternal, custom, "en", "zh-CN");
    expect(groups.map((g) => g.id)).toEqual([
      "flat-0",
      "group:engage",
      "flat-1",
      "unconfigured-plugins",
      "unconfigured-system",
    ]);
    expect(groups[0]?.items.map((i) => i.id)).toEqual(["dashboard"]);
    expect(groups[1]?.title).toBe("Engagement");
    expect(groups[1]?.collapsible).toBe(true);
    expect(groups[1]?.defaultCollapsed).toBe(true);
    expect(groups[1]?.items.map((i) => i.id)).toEqual(["guestbook"]);
    expect(groups[2]?.items.map((i) => i.id)).toEqual(["entries"]);
    expect(groups[3]?.items.map((i) => i.id)).toEqual(["polls"]);
    expect(groups[4]?.items.map((i) => i.id)).toEqual(["settings"]);
  });

  test("prevents locking out settings even if hidden or trapped inside a hidden group", () => {
    const custom: AdminMenuItemConfig[] = [
      {
        id: "group:hidden",
        kind: "group",
        label: "Hidden",
        visible: false,
        children: [{ id: "settings", kind: "item", visible: false }],
      },
    ];
    const groups = buildAdminSidebarGroups(SAMPLE_ITEMS, isExternal, custom, "zh-CN", "zh-CN");
    const renderedIds = groups.flatMap((g) => g.items.map((i) => i.id));
    expect(renderedIds).toContain("settings");
  });

  test("cloneAdminMenu deep-clones groups and labels", () => {
    const original: AdminMenuItemConfig[] = [
      {
        id: "g1",
        kind: "group",
        label: "A",
        labels: { en: "A" },
        visible: true,
        children: [{ id: "dashboard", kind: "item", visible: true }],
      },
    ];
    const copy = cloneAdminMenu(original)!;
    expect(copy).toEqual(original);
    if (copy[0]?.kind === "group") {
      copy[0].labels!.en = "B";
      copy[0].children![0]!.visible = false;
    }
    expect(original[0]?.kind === "group" && original[0].labels?.en).toBe("A");
    expect(original[0]?.kind === "group" && original[0].children?.[0]?.visible).toBe(true);
    expect(
      resolveAdminMenuGroupLabel(
        { id: "g1", label: "中文组", labels: { en: "English Group" } },
        "en",
        "zh-CN",
      ),
    ).toBe("English Group");
  });
});
