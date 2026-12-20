import {
  type AdminMenuItemOrigin,
  isLockedAdminMenuItem,
  resolveAdminMenuGroupLabel,
  resolveDefaultAdminMenuOrder,
} from "@openrin/admin-runtime";
import {
  type AdminMenuGroupItemConfig,
  type AdminMenuItemConfig,
  type AdminMenuLeafItemConfig,
  type SupportedLocale,
} from "@openrin/contracts";

export interface AdminMenuCatalogEntry {
  readonly id: string;
  readonly to: string;
  readonly label: string;
  readonly section: string;
  readonly order: number;
  readonly pluginId?: string;
  readonly origin: AdminMenuItemOrigin;
}

export interface DisplayAdminMenuRow {
  readonly item: AdminMenuItemConfig;
  readonly fullIndex: number;
  readonly parentFullIndex?: number;
  readonly childIndex?: number;
  readonly entry: AdminMenuCatalogEntry | null;
  readonly displayLabel: string;
  readonly pathText: string;
  readonly origin: AdminMenuItemOrigin | null;
  readonly locked: boolean;
  readonly children?: DisplayAdminMenuRow[];
}

export function buildFullAdminMenuList(
  adminMenu: readonly AdminMenuItemConfig[] | null,
  catalog: readonly AdminMenuCatalogEntry[],
  isExternalPlugin: (pluginId: string) => boolean,
): AdminMenuItemConfig[] {
  const ordered = resolveDefaultAdminMenuOrder(catalog, isExternalPlugin);
  const seenIds = new Set<string>();
  const merged: AdminMenuItemConfig[] = [];

  if (adminMenu) {
    for (const item of adminMenu) {
      if (item.kind === "item") {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        merged.push({
          id: item.id,
          kind: "item",
          visible: isLockedAdminMenuItem(item.id) ? true : item.visible,
        });
      } else {
        const children: AdminMenuLeafItemConfig[] = [];
        for (const child of item.children ?? []) {
          if (seenIds.has(child.id)) continue;
          seenIds.add(child.id);
          children.push({
            id: child.id,
            kind: "item",
            visible: isLockedAdminMenuItem(child.id) ? true : child.visible,
          });
        }
        merged.push({
          id: item.id,
          kind: "group",
          ...(item.label !== undefined ? { label: item.label } : {}),
          ...(item.labels ? { labels: { ...item.labels } } : {}),
          visible: item.visible,
          ...(item.collapsed ? { collapsed: true } : {}),
          children,
        } as AdminMenuGroupItemConfig);
      }
    }
  }

  for (const entry of ordered) {
    if (!seenIds.has(entry.id)) {
      seenIds.add(entry.id);
      merged.push({ id: entry.id, kind: "item", visible: true });
    }
  }

  return merged;
}

export function buildDisplayAdminMenuRows(
  fullList: readonly AdminMenuItemConfig[],
  catalogMap: ReadonlyMap<string, AdminMenuCatalogEntry>,
  locale: SupportedLocale,
  defaultLocale: SupportedLocale,
): DisplayAdminMenuRow[] {
  const rows: DisplayAdminMenuRow[] = [];

  for (let i = 0; i < fullList.length; i += 1) {
    const item = fullList[i];
    if (!item) continue;

    if (item.kind === "group") {
      const childRows: DisplayAdminMenuRow[] = [];
      const children = item.children ?? [];
      for (let j = 0; j < children.length; j += 1) {
        const child = children[j];
        if (!child) continue;
        const entry = catalogMap.get(child.id) ?? null;
        if (!entry) continue;
        childRows.push({
          item: child,
          fullIndex: j,
          parentFullIndex: i,
          childIndex: j,
          entry,
          displayLabel: entry.label,
          pathText: entry.to,
          origin: entry.origin,
          locked: isLockedAdminMenuItem(child.id),
        });
      }
      rows.push({
        item,
        fullIndex: i,
        entry: null,
        displayLabel: resolveAdminMenuGroupLabel(item, locale, defaultLocale),
        pathText: "",
        origin: null,
        locked: false,
        children: childRows,
      });
      continue;
    }

    const entry = catalogMap.get(item.id) ?? null;
    if (!entry) continue;
    rows.push({
      item,
      fullIndex: i,
      entry,
      displayLabel: entry.label,
      pathText: entry.to,
      origin: entry.origin,
      locked: isLockedAdminMenuItem(item.id),
    });
  }

  return rows;
}
