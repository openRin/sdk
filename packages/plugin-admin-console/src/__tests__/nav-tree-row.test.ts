import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("nav-tree-row interactive selectors", () => {
  test("scopes :focus-visible, :hover, and [data-drop] selectors to interactive row surfaces", () => {
    const lessSrc = readFileSync(resolve(import.meta.dir, "../admin/nav-tree-row.less"), "utf8");

    const outerBlock = lessSrc.match(/^\.nav-tree-row\s*\{[\s\S]*?\n\}/m)?.[0] ?? "";
    expect(outerBlock).not.toBe("");
    expect(outerBlock).toContain('&[data-hidden="true"]');
    expect(outerBlock).toContain('&[data-dragging="true"]');
    expect(outerBlock).not.toContain("&:hover");
    expect(outerBlock).not.toContain("&:focus-visible");
    expect(outerBlock).not.toContain("&[data-drop=");

    const surfaceBlock =
      lessSrc.match(/\.nav-tree-row--inner,\s*\.nav-tree-row--divider\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(surfaceBlock).not.toBe("");
    expect(surfaceBlock).toContain("&:hover");
    expect(surfaceBlock).toContain("&:focus-visible");
    expect(surfaceBlock).toContain('&[data-drop="before"]');
    expect(surfaceBlock).toContain('&[data-drop="after"]');
    expect(surfaceBlock).toContain('&[data-drop="inside"]');

    expect(lessSrc).toContain("@media (prefers-reduced-motion: reduce)");
    expect(lessSrc).not.toMatch(/border-left|border-inline-start/);
  });

  test("NavTreeRow.vue and AdminMenuTreeRow.vue bind tabindex and data-drop on the styled interactive elements", () => {
    const navRowSrc = readFileSync(resolve(import.meta.dir, "../admin/NavTreeRow.vue"), "utf8");
    const adminRowSrc = readFileSync(
      resolve(import.meta.dir, "../admin/AdminMenuTreeRow.vue"),
      "utf8",
    );

    expect(navRowSrc).toContain('class="nav-tree-row nav-tree-row--divider"');
    expect(navRowSrc).toContain(
      ":class=\"['nav-tree-row--inner', isChild && 'nav-tree-row--child']\"",
    );
    expect(adminRowSrc).toContain(
      ":class=\"['nav-tree-row--inner', isChild && 'nav-tree-row--child']\"",
    );

    for (const src of [navRowSrc, adminRowSrc]) {
      expect(src).toContain('tabindex="0"');
      expect(src).toContain(':data-drop="dropPos ?? undefined"');
      expect(src).toContain(":data-dragging=\"isSelfDragging ? 'true' : undefined\"");
    }
  });
});
