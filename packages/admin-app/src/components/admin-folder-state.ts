import type { AdminSidebarRenderGroup } from "@openrin/admin-runtime";

export type FolderOpenState = Record<string, boolean>;

export function isAdminFolderOpen(
  group: AdminSidebarRenderGroup<{ to: string }>,
  state: Readonly<FolderOpenState>,
  isNavActive: (to: string) => boolean,
): boolean {
  const explicit = state[group.id];
  if (explicit !== undefined) return explicit;
  if (group.items.some((item) => isNavActive(item.to))) return true;
  return !group.defaultCollapsed;
}

export function toggleAdminFolder(
  group: AdminSidebarRenderGroup<{ to: string }>,
  state: FolderOpenState,
  isNavActive: (to: string) => boolean,
): boolean {
  const next = !isAdminFolderOpen(group, state, isNavActive);
  state[group.id] = next;
  return next;
}

export function clearCollapsedActiveFolders(
  groups: readonly AdminSidebarRenderGroup<{ to: string }>[],
  state: FolderOpenState,
  isNavActive: (to: string) => boolean,
): void {
  for (const group of groups) {
    if (state[group.id] === false && group.items.some((item) => isNavActive(item.to))) {
      delete state[group.id];
    }
  }
}
