export type AdminSidebarGroupId = "core" | "plugins" | "system";

export interface AdminNavGroupCandidate {
  readonly section?: string;
  readonly order?: number;
  readonly pluginId?: string;
}

export interface AdminSidebarNavGroup<T extends AdminNavGroupCandidate> {
  readonly id: AdminSidebarGroupId;
  readonly titleKey?: "admin.navGroupPlugins" | "admin.navGroupSystem";
  readonly items: readonly T[];
}

const CORE_SECTION_RANK: Readonly<Record<string, number>> = {
  overview: 0,
  content: 1,
  appearance: 2,
};

export function groupAdminNavItems<T extends AdminNavGroupCandidate>(
  items: readonly T[],
  isExternalPlugin: (pluginId: string) => boolean,
): AdminSidebarNavGroup<T>[] {
  const core: T[] = [];
  const plugins: T[] = [];
  const system: T[] = [];

  for (const item of items) {
    if (item.pluginId && item.pluginId !== "admin-console" && isExternalPlugin(item.pluginId)) {
      plugins.push(item);
    } else if (item.section === "system") {
      system.push(item);
    } else {
      core.push(item);
    }
  }

  core.sort((a, b) => {
    const rankDiff =
      (CORE_SECTION_RANK[a.section ?? "content"] ?? 1) -
      (CORE_SECTION_RANK[b.section ?? "content"] ?? 1);
    if (rankDiff !== 0) return rankDiff;
    return (a.order ?? 100) - (b.order ?? 100);
  });
  plugins.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  system.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  const groups: AdminSidebarNavGroup<T>[] = [];
  if (core.length > 0) groups.push({ id: "core", items: core });
  if (plugins.length > 0) {
    groups.push({ id: "plugins", titleKey: "admin.navGroupPlugins", items: plugins });
  }
  if (system.length > 0) {
    groups.push({ id: "system", titleKey: "admin.navGroupSystem", items: system });
  }
  return groups;
}
