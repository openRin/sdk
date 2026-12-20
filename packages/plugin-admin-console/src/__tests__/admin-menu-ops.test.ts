import { describe, expect, test } from "bun:test";
import type { AdminMenuItemConfig } from "@openrin/contracts";
import {
  type AdminMenuCatalogEntry,
  buildDisplayAdminMenuRows,
  buildFullAdminMenuList,
  extractAdminChildToTopLevel,
  indentAdminItemIntoPreviousGroup,
  moveAdminChildItem,
  moveAdminChildToGroup,
  moveAdminTopLevelItem,
  nestAdminItemIntoGroup,
  outdentAdminChildFromGroup,
  reorderAdminChildByKeyboard,
  reorderAdminTopLevelByKeyboard,
  ungroupAdminMenuItem,
} from "../admin/admin-menu-ops.ts";

const CATALOG: AdminMenuCatalogEntry[] = [
  { id: "dashboard", to: "/", label: "概览", section: "overview", order: 1, origin: "core" },
  { id: "entries", to: "/entries", label: "文章", section: "content", order: 10, origin: "core" },
  {
    id: "guestbook",
    to: "/guestbook",
    label: "留言板",
    section: "content",
    order: 30,
    pluginId: "guestbook",
    origin: "plugins",
  },
  {
    id: "settings",
    to: "/settings",
    label: "站点设置",
    section: "system",
    order: 40,
    origin: "system",
  },
];

const isExternal = (id: string) => id === "guestbook";

describe("admin-menu-ops", () => {
  test("buildFullAdminMenuList merges saved config, locks settings visible, and appends new plugins", () => {
    const saved: AdminMenuItemConfig[] = [
      { id: "dashboard", kind: "item", visible: true },
      { id: "settings", kind: "item", visible: false },
    ];
    const full = buildFullAdminMenuList(saved, CATALOG, isExternal);
    expect(full.map((i) => i.id)).toEqual(["dashboard", "settings", "entries", "guestbook"]);
    expect(full[1]?.visible).toBe(true);

    const rows = buildDisplayAdminMenuRows(
      full,
      new Map(CATALOG.map((c) => [c.id, c])),
      "zh-CN",
      "zh-CN",
    );
    expect(rows.find((r) => r.item.id === "settings")?.locked).toBe(true);
    expect(rows.find((r) => r.item.id === "guestbook")?.origin).toBe("plugins");
  });

  test("drag-and-drop reorder, nest, move between groups, extract, and ungroup preserve children", () => {
    const base: AdminMenuItemConfig[] = [
      { id: "dashboard", kind: "item", visible: true },
      { id: "g1", kind: "group", label: "组一", visible: true, children: [] },
      { id: "g2", kind: "group", label: "组二", visible: true, children: [] },
      { id: "guestbook", kind: "item", visible: true },
      { id: "entries", kind: "item", visible: true },
    ];

    const moved = moveAdminTopLevelItem(base, 4, 0);
    expect(moved[0]?.id).toBe("entries");

    const nested = nestAdminItemIntoGroup(base, 3, 1);
    expect(nested[1]?.kind === "group" && nested[1].children?.map((c) => c.id)).toEqual([
      "guestbook",
    ]);

    const nested2 = nestAdminItemIntoGroup(nested, 3, 1, 0);
    expect(nested2[1]?.kind === "group" && nested2[1].children?.map((c) => c.id)).toEqual([
      "entries",
      "guestbook",
    ]);

    const reorderedChild = moveAdminChildItem(nested2, 1, 1, 0);
    expect(
      reorderedChild[1]?.kind === "group" && reorderedChild[1].children?.map((c) => c.id),
    ).toEqual(["guestbook", "entries"]);

    const movedGroup = moveAdminChildToGroup(reorderedChild, 1, 0, 2);
    expect(movedGroup[2]?.kind === "group" && movedGroup[2].children?.map((c) => c.id)).toEqual([
      "guestbook",
    ]);

    const extracted = extractAdminChildToTopLevel(movedGroup, 2, 0, 0);
    expect(extracted[0]?.id).toBe("guestbook");

    const ungrouped = ungroupAdminMenuItem(nested2, 1);
    expect(ungrouped.map((i) => i.id)).toEqual(["dashboard", "entries", "guestbook", "g2"]);
  });

  test("keyboard reorder, indent, and outdent work cleanly", () => {
    const base: AdminMenuItemConfig[] = [
      { id: "g1", kind: "group", label: "组一", visible: true, children: [] },
      { id: "entries", kind: "item", visible: true },
      { id: "guestbook", kind: "item", visible: true },
    ];

    const up = reorderAdminTopLevelByKeyboard(base, 2, -1);
    expect(up.map((i) => i.id)).toEqual(["g1", "guestbook", "entries"]);

    const indented = indentAdminItemIntoPreviousGroup(up, 1);
    expect(indented[0]?.kind === "group" && indented[0].children?.map((c) => c.id)).toEqual([
      "guestbook",
    ]);

    const indented2 = indentAdminItemIntoPreviousGroup(indented, 1);
    const childUp = reorderAdminChildByKeyboard(indented2, 0, 1, -1);
    expect(childUp[0]?.kind === "group" && childUp[0].children?.map((c) => c.id)).toEqual([
      "entries",
      "guestbook",
    ]);

    const outdented = outdentAdminChildFromGroup(childUp, 0, 0);
    expect(outdented.map((i) => i.id)).toEqual(["g1", "entries"]);
  });
});
