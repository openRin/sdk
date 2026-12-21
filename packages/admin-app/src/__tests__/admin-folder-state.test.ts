import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminSidebarRenderGroup } from "@openrin/admin-runtime";
import {
  clearCollapsedActiveFolders,
  type FolderOpenState,
  isAdminFolderOpen,
  toggleAdminFolder,
} from "../components/admin-folder-state.ts";

function makeGroup(
  id: string,
  paths: readonly string[],
  defaultCollapsed = true,
): AdminSidebarRenderGroup<{ to: string }> {
  return {
    id,
    collapsible: true,
    defaultCollapsed,
    items: paths.map((to) => ({ to })),
  };
}

describe("admin sidebar folder open/collapse state", () => {
  test("opens the active group by default but allows manually collapsing and reopening it", () => {
    const opsGroup = makeGroup("group:ops", ["/modules", "/settings"], true);
    const contentGroup = makeGroup("group:content", ["/entries", "/tags"], true);
    const state: FolderOpenState = {};
    const isActive = (to: string) => to === "/settings";

    // Active group defaults open even when defaultCollapsed=true; inactive group stays collapsed
    expect(isAdminFolderOpen(opsGroup, state, isActive)).toBe(true);
    expect(isAdminFolderOpen(contentGroup, state, isActive)).toBe(false);

    // Manually collapsing the active group must persist as collapsed
    expect(toggleAdminFolder(opsGroup, state, isActive)).toBe(false);
    expect(isAdminFolderOpen(opsGroup, state, isActive)).toBe(false);
    expect(state["group:ops"]).toBe(false);

    // Reopening the active group works symmetrically
    expect(toggleAdminFolder(opsGroup, state, isActive)).toBe(true);
    expect(isAdminFolderOpen(opsGroup, state, isActive)).toBe(true);
    expect(state["group:ops"]).toBe(true);
  });

  test("clears explicit collapse when navigating into a route inside that group", () => {
    const opsGroup = makeGroup("group:ops", ["/modules", "/settings"], true);
    const contentGroup = makeGroup("group:content", ["/entries", "/tags"], true);
    const state: FolderOpenState = { "group:ops": false, "group:content": false };

    clearCollapsedActiveFolders([opsGroup, contentGroup], state, (to) => to === "/modules");

    expect(state["group:ops"]).toBeUndefined();
    expect(state["group:content"]).toBe(false);
    expect(isAdminFolderOpen(opsGroup, state, (to) => to === "/modules")).toBe(true);
    expect(isAdminFolderOpen(contentGroup, state, (to) => to === "/modules")).toBe(false);
  });

  test("admin shell and mobile drawer styles respect prefers-reduced-motion", () => {
    const shellLess = readFileSync(resolve(import.meta.dir, "../styles/shell.less"), "utf8");
    const mobileLess = readFileSync(
      resolve(import.meta.dir, "../styles/_shell-mobile.less"),
      "utf8",
    );

    expect(shellLess).toContain("@media (prefers-reduced-motion: reduce)");
    expect(shellLess).toContain(".admin-nav-link");
    expect(shellLess).toContain(".admin-nav-progress::after");
    expect(mobileLess).toContain("@media (prefers-reduced-motion: reduce)");
    expect(mobileLess).toContain(".admin-sidebar");
  });
});
