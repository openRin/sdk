import { describe, expect, test } from "bun:test";
import type { BuiltinNavItemDTO, SiteNavItemConfig } from "@openrin/contracts";
import {
  buildDisplayNavRows,
  buildFullNavConfigList,
  cleanLocaleLabels,
  createCustomNavId,
  createGroupNavId,
  extractChildToTopLevel,
  indentLeafIntoPreviousGroup,
  insertFoldDivider,
  moveChildItem,
  moveChildToGroup,
  moveTopLevelItem,
  nestLeafIntoGroup,
  outdentChildFromGroup,
  resolveNavDisplayLabel,
  ungroupNavItem,
} from "../admin/nav-helpers.ts";

const BUILTINS: BuiltinNavItemDTO[] = [
  { target: "/", path: "/", labels: { en: "Home", "zh-CN": "首页" }, defaultLabel: "Home" },
  { target: "/tags", path: "/tags", labels: { en: "Tags", "zh-CN": "标签" }, defaultLabel: "Tags" },
];

describe("nav-helpers", () => {
  test("merges defaults when navigation is null", () => {
    const full = buildFullNavConfigList(null, BUILTINS);
    expect(full.map((item) => item.target)).toEqual(["/", "/tags"]);
    expect(full.every((item) => item.visible)).toBe(true);
  });

  test("preserves dormant disabled-module builtin items while hiding them from display rows", () => {
    const saved: SiteNavItemConfig[] = [
      { id: "builtin:/", kind: "builtin", target: "/", visible: true },
      { id: "builtin:/friends", kind: "builtin", target: "/friends", visible: true },
      {
        id: "custom:gh",
        kind: "custom",
        href: "https://github.com",
        label: "GitHub",
        visible: true,
        external: true,
      },
    ];
    const full = buildFullNavConfigList(saved, BUILTINS);
    // Dormant /friends is kept in place, newly enabled /tags is appended
    expect(full.map((item) => item.id)).toEqual([
      "builtin:/",
      "builtin:/friends",
      "custom:gh",
      "builtin:/tags",
    ]);

    const rows = buildDisplayNavRows(full, BUILTINS, "zh-CN", "zh-CN");
    expect(rows.map((r) => [r.item.id, r.fullIndex, r.displayLabel])).toEqual([
      ["builtin:/", 0, "首页"],
      ["custom:gh", 2, "GitHub"],
      ["builtin:/tags", 3, "标签"],
    ]);
  });

  test("tracks builtin targets inside groups so they are never duplicated at top level", () => {
    const saved: SiteNavItemConfig[] = [
      { id: "builtin:/", kind: "builtin", target: "/", visible: true },
      {
        id: "group:more",
        kind: "group",
        label: "More",
        visible: true,
        children: [{ id: "builtin:/tags", kind: "builtin", target: "/tags", visible: true }],
      },
    ];
    const full = buildFullNavConfigList(saved, BUILTINS);
    expect(full.map((item) => item.id)).toEqual(["builtin:/", "group:more"]);
    const rows = buildDisplayNavRows(full, BUILTINS, "en", "en");
    expect(rows[1]?.children?.map((c) => [c.item.id, c.parentFullIndex, c.childIndex])).toEqual([
      ["builtin:/tags", 1, 0],
    ]);
  });

  test("supports pure tree ops: insertFoldDivider, nest, move, extract, ungroup, keyboard indent/outdent", () => {
    const sixVisible: SiteNavItemConfig[] = Array.from({ length: 6 }, (_, i) => ({
      id: `custom:${i}`,
      kind: "custom",
      href: `/p-${i}`,
      label: `P ${i}`,
      visible: true,
    }));
    const withDivider = insertFoldDivider(sixVisible);
    expect(withDivider.map((i) => i.id)).toEqual([
      "custom:0",
      "custom:1",
      "custom:2",
      "custom:3",
      "custom:4",
      "divider:fold",
      "custom:5",
    ]);
    expect(insertFoldDivider(withDivider)).toHaveLength(7);

    const shortList = sixVisible.slice(0, 2);
    expect(insertFoldDivider(shortList).map((i) => i.id)).toEqual([
      "custom:0",
      "custom:1",
      "divider:fold",
    ]);

    const tree: SiteNavItemConfig[] = [
      { id: "builtin:/", kind: "builtin", target: "/", visible: true },
      { id: "group:g1", kind: "group", label: "G1", visible: true, children: [] },
      { id: "builtin:/tags", kind: "builtin", target: "/tags", visible: true },
      { id: "group:g2", kind: "group", label: "G2", visible: true, children: [] },
      { id: "custom:a", kind: "custom", href: "/a", label: "A", visible: true },
    ];
    const nested = nestLeafIntoGroup(tree, 2, 1);
    expect(nested.map((i) => i.id)).toEqual(["builtin:/", "group:g1", "group:g2", "custom:a"]);
    expect(nested[1]?.children?.map((c) => c.id)).toEqual(["builtin:/tags"]);

    const indented = indentLeafIntoPreviousGroup(nested, 3);
    expect(indented[2]?.children?.map((c) => c.id)).toEqual(["custom:a"]);

    const movedGroup = moveChildToGroup(indented, 2, 0, 1, 0);
    expect(movedGroup[1]?.children?.map((c) => c.id)).toEqual(["custom:a", "builtin:/tags"]);

    const reorderedChild = moveChildItem(movedGroup, 1, 0, 2);
    expect(reorderedChild[1]?.children?.map((c) => c.id)).toEqual(["builtin:/tags", "custom:a"]);

    const outdented = outdentChildFromGroup(reorderedChild, 1, 0);
    expect(outdented.map((i) => i.id)).toEqual([
      "builtin:/",
      "group:g1",
      "builtin:/tags",
      "group:g2",
    ]);

    const extracted = extractChildToTopLevel(outdented, 1, 0, 0);
    expect(extracted.map((i) => i.id)).toEqual([
      "custom:a",
      "builtin:/",
      "group:g1",
      "builtin:/tags",
      "group:g2",
    ]);

    const reorderedTop = moveTopLevelItem(extracted, 0, 2);
    expect(reorderedTop.map((i) => i.id)).toEqual([
      "builtin:/",
      "custom:a",
      "group:g1",
      "builtin:/tags",
      "group:g2",
    ]);

    const ungrouped = ungroupNavItem(movedGroup, 1);
    expect(ungrouped.map((i) => i.id)).toEqual([
      "builtin:/",
      "custom:a",
      "builtin:/tags",
      "group:g2",
    ]);
  });

  test("resolves localized overrides before builtin defaults", () => {
    const item: SiteNavItemConfig = {
      id: "builtin:/",
      kind: "builtin",
      target: "/",
      label: "Start",
      labels: { ja: "ホーム" },
      visible: true,
    };
    expect(resolveNavDisplayLabel(item, BUILTINS[0]!, "ja", "en")).toBe("ホーム");
    expect(resolveNavDisplayLabel(item, BUILTINS[0]!, "en", "en")).toBe("Start");
  });

  test("generates unique custom/group ids and cleans locale label maps", () => {
    expect(createCustomNavId([]).startsWith("custom:")).toBe(true);
    expect(createGroupNavId([]).startsWith("group:")).toBe(true);
    expect(cleanLocaleLabels({ en: " About ", "zh-CN": "   " })).toEqual({ en: "About" });
    expect(cleanLocaleLabels({ en: "   " })).toBeUndefined();
  });
});
