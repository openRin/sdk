import {
  type AdminNavGroupCandidate,
  type AdminSidebarRenderGroup,
  buildDefaultAdminNavGroups,
} from "@openrin/admin-runtime";

export type AdminSidebarGroupId = "core" | "plugins" | "system";
export type { AdminNavGroupCandidate };
export type AdminSidebarNavGroup<T extends AdminNavGroupCandidate> = AdminSidebarRenderGroup<T>;

export function groupAdminNavItems<T extends AdminNavGroupCandidate>(
  items: readonly T[],
  isExternalPlugin: (pluginId: string) => boolean,
): AdminSidebarNavGroup<T>[] {
  return buildDefaultAdminNavGroups(items, isExternalPlugin);
}
