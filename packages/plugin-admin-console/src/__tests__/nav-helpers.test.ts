import { describe, expect, test } from "bun:test";
import type { BuiltinNavItemDTO, SiteNavItemConfig } from "@openrin/contracts";
import {
  buildDisplayNavRows,
  buildFullNavConfigList,
  cleanLocaleLabels,
  createCustomNavId,
  resolveNavDisplayLabel,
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

  test("generates unique custom ids and cleans locale label maps", () => {
    const id = createCustomNavId([]);
    expect(id.startsWith("custom:")).toBe(true);
    expect(cleanLocaleLabels({ en: " About ", "zh-CN": "   " })).toEqual({ en: "About" });
    expect(cleanLocaleLabels({ en: "   " })).toBeUndefined();
  });
});
