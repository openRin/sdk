import {
  type AdminMenuGroupItemConfig,
  type AdminMenuItemConfig,
  type AdminMenuLeafItemConfig,
  LOCKED_ADMIN_MENU_ITEM_IDS,
  type SupportedLocale,
} from "@openrin/contracts";

const LOCKED_SET: ReadonlySet<string> = new Set(LOCKED_ADMIN_MENU_ITEM_IDS);

/** Plugin ID of the built-in admin shell console (excluded from external provenance badges). */
export const ADMIN_CONSOLE_PLUGIN_ID = "admin-console";

export function isCoreAdminPluginId(pluginId?: string): boolean {
  return !pluginId || pluginId === ADMIN_CONSOLE_PLUGIN_ID;
}

const CORE_SECTION_RANK: Readonly<Record<string, number>> = {
  overview: 0,
  content: 1,
  appearance: 2,
};

export type AdminMenuItemOrigin = "core" | "plugins" | "system";

export interface AdminNavGroupCandidate {
  readonly id?: string;
  readonly section?: string;
  readonly order?: number;
  readonly pluginId?: string;
}

export interface AdminSidebarRenderGroup<T> {
  readonly id: string;
  readonly title?: string;
  readonly titleKey?: "admin.navGroupPlugins" | "admin.navGroupSystem";
  readonly collapsible?: boolean;
  readonly defaultCollapsed?: boolean;
  readonly items: readonly T[];
}

function cloneLeaf(item: AdminMenuLeafItemConfig): AdminMenuLeafItemConfig {
  return { id: item.id, kind: "item", visible: item.visible };
}

export function cloneAdminMenu(
  items: readonly AdminMenuItemConfig[] | null | undefined,
): AdminMenuItemConfig[] | null {
  if (!items) return null;
  return items.map((item) => {
    if (item.kind === "item") return cloneLeaf(item);
    return {
      id: item.id,
      kind: "group",
      ...(item.label !== undefined ? { label: item.label } : {}),
      ...(item.labels ? { labels: { ...item.labels } } : {}),
      visible: item.visible,
      ...(item.collapsed ? { collapsed: true } : {}),
      ...(item.children ? { children: item.children.map(cloneLeaf) } : {}),
    };
  });
}

export function isLockedAdminMenuItem(id: string): boolean {
  return LOCKED_SET.has(id);
}

export function classifyAdminNavOrigin(
  item: AdminNavGroupCandidate,
  isExternalPlugin: (pluginId: string) => boolean,
): AdminMenuItemOrigin {
  if (item.pluginId && !isCoreAdminPluginId(item.pluginId) && isExternalPlugin(item.pluginId)) {
    return "plugins";
  }
  if (item.section === "system") return "system";
  return "core";
}

export function resolveAdminMenuGroupLabel(
  group: Pick<AdminMenuGroupItemConfig, "id" | "label" | "labels">,
  activeLocale: SupportedLocale,
  defaultLocale: SupportedLocale,
): string {
  const anyLabel = Object.values(group.labels ?? {})
    .find((v) => v?.trim())
    ?.trim();
  return (
    group.labels?.[activeLocale]?.trim() ||
    group.label?.trim() ||
    group.labels?.[defaultLocale]?.trim() ||
    anyLabel ||
    group.id
  );
}

export function buildDefaultAdminNavGroups<T extends AdminNavGroupCandidate>(
  items: readonly T[],
  isExternalPlugin: (pluginId: string) => boolean,
): AdminSidebarRenderGroup<T>[] {
  const core: T[] = [];
  const plugins: T[] = [];
  const system: T[] = [];

  for (const item of items) {
    const origin = classifyAdminNavOrigin(item, isExternalPlugin);
    if (origin === "plugins") plugins.push(item);
    else if (origin === "system") system.push(item);
    else core.push(item);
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

  const groups: AdminSidebarRenderGroup<T>[] = [];
  if (core.length > 0) groups.push({ id: "core", items: core });
  if (plugins.length > 0) {
    groups.push({ id: "plugins", titleKey: "admin.navGroupPlugins", items: plugins });
  }
  if (system.length > 0) {
    groups.push({ id: "system", titleKey: "admin.navGroupSystem", items: system });
  }
  return groups;
}

export function resolveDefaultAdminMenuOrder<T extends AdminNavGroupCandidate>(
  items: readonly T[],
  isExternalPlugin: (pluginId: string) => boolean,
): T[] {
  return buildDefaultAdminNavGroups(items, isExternalPlugin).flatMap((g) => g.items);
}

export function buildAdminSidebarGroups<T extends AdminNavGroupCandidate & { readonly id: string }>(
  items: readonly T[],
  isExternalPlugin: (pluginId: string) => boolean,
  customMenu: readonly AdminMenuItemConfig[] | null | undefined,
  activeLocale: SupportedLocale,
  defaultLocale: SupportedLocale = "zh-CN",
): AdminSidebarRenderGroup<T>[] {
  if (!customMenu) {
    return buildDefaultAdminNavGroups(items, isExternalPlugin);
  }

  const byId = new Map<string, T>();
  for (const item of items) {
    byId.set(item.id, item);
  }

  const configuredIds = new Set<string>();
  const renderedLockedIds = new Set<string>();
  const groups: AdminSidebarRenderGroup<T>[] = [];
  let flatBuffer: T[] = [];
  let flatIdx = 0;

  const flushFlat = () => {
    if (flatBuffer.length === 0) return;
    groups.push({
      id: `flat-${flatIdx}`,
      collapsible: false,
      items: flatBuffer,
    });
    flatIdx += 1;
    flatBuffer = [];
  };

  for (const entry of customMenu) {
    if (entry.kind === "item") {
      configuredIds.add(entry.id);
      const item = byId.get(entry.id);
      if (!item) continue;
      const locked = isLockedAdminMenuItem(entry.id);
      if (!entry.visible && !locked) continue;
      flatBuffer.push(item);
      if (locked) renderedLockedIds.add(entry.id);
      continue;
    }

    const children = entry.children ?? [];
    const visibleChildren: T[] = [];
    for (const child of children) {
      configuredIds.add(child.id);
      const item = byId.get(child.id);
      if (!item) continue;
      const locked = isLockedAdminMenuItem(child.id);
      if (!entry.visible && !locked) continue;
      if (!child.visible && !locked) continue;
      visibleChildren.push(item);
      if (locked) renderedLockedIds.add(child.id);
    }

    if (!entry.visible) {
      // Hoist any locked item trapped inside a hidden folder so admins cannot lose access
      for (const item of visibleChildren) {
        if (isLockedAdminMenuItem(item.id)) flatBuffer.push(item);
      }
      continue;
    }

    if (visibleChildren.length === 0) continue;
    flushFlat();
    groups.push({
      id: entry.id,
      title: resolveAdminMenuGroupLabel(entry, activeLocale, defaultLocale),
      collapsible: true,
      defaultCollapsed: Boolean(entry.collapsed),
      items: visibleChildren,
    });
  }

  flushFlat();

  const remaining = items.filter(
    (item) =>
      !configuredIds.has(item.id) ||
      (isLockedAdminMenuItem(item.id) && !renderedLockedIds.has(item.id)),
  );
  if (remaining.length > 0) {
    const remainingGroups = buildDefaultAdminNavGroups(remaining, isExternalPlugin);
    for (const group of remainingGroups) {
      groups.push({
        ...group,
        id: `unconfigured-${group.id}`,
      });
    }
  }

  return groups;
}
