import {
  type AdminMenuItemConfig,
  type AdminMenuLeafItemConfig,
  MAX_ADMIN_MENU_GROUP_CHILDREN,
  MAX_ADMIN_MENU_ITEMS,
} from "@openrin/contracts";

export {
  type AdminMenuCatalogEntry,
  buildDisplayAdminMenuRows,
  buildFullAdminMenuList,
  type DisplayAdminMenuRow,
} from "./admin-menu-display.ts";

function cloneLeaf(item: AdminMenuLeafItemConfig): AdminMenuLeafItemConfig {
  return { id: item.id, kind: "item", visible: item.visible };
}

function cloneItem(item: AdminMenuItemConfig): AdminMenuItemConfig {
  if (item.kind === "item") return cloneLeaf(item);
  return {
    id: item.id,
    kind: "group",
    ...(item.label !== undefined ? { label: item.label } : {}),
    ...(item.labels ? { labels: { ...item.labels } } : {}),
    visible: item.visible,
    ...(item.collapsed ? { collapsed: true } : {}),
    children: item.children ? item.children.map(cloneLeaf) : [],
  };
}

function cloneList(list: readonly AdminMenuItemConfig[]): AdminMenuItemConfig[] {
  return list.map(cloneItem);
}

export function countTotalAdminMenuItems(list: readonly AdminMenuItemConfig[]): number {
  let count = 0;
  for (const item of list) {
    count += 1;
    if (item.kind === "group" && item.children) count += item.children.length;
  }
  return count;
}

export function canAddAdminMenuGroup(list: readonly AdminMenuItemConfig[]): boolean {
  return countTotalAdminMenuItems(list) < MAX_ADMIN_MENU_ITEMS;
}

export function createAdminGroupId(existing: readonly AdminMenuItemConfig[]): string {
  const ids = new Set<string>();
  for (const item of existing) {
    ids.add(item.id);
    if (item.kind === "group" && item.children) {
      for (const child of item.children) ids.add(child.id);
    }
  }
  const base =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? `group:${crypto.randomUUID().slice(0, 8)}`
      : `group:${Date.now().toString(36)}`;
  if (!ids.has(base)) return base;
  let suffix = 2;
  while (ids.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function moveAdminTopLevelItem(
  list: readonly AdminMenuItemConfig[],
  fromIndex: number,
  toIndex: number,
): AdminMenuItemConfig[] {
  if (
    fromIndex < 0 ||
    fromIndex >= list.length ||
    toIndex < 0 ||
    toIndex > list.length ||
    fromIndex === toIndex
  ) {
    return cloneList(list);
  }
  const next = cloneList(list);
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return next;
  const adjusted = fromIndex < toIndex ? toIndex - 1 : toIndex;
  next.splice(Math.max(0, Math.min(next.length, adjusted)), 0, moved);
  return next;
}

export function moveAdminChildItem(
  list: readonly AdminMenuItemConfig[],
  groupIndex: number,
  fromChildIndex: number,
  toChildIndex: number,
): AdminMenuItemConfig[] {
  const next = cloneList(list);
  const group = next[groupIndex];
  if (group?.kind !== "group" || !group.children) return next;
  if (
    fromChildIndex < 0 ||
    fromChildIndex >= group.children.length ||
    toChildIndex < 0 ||
    toChildIndex > group.children.length ||
    fromChildIndex === toChildIndex
  ) {
    return next;
  }
  const [moved] = group.children.splice(fromChildIndex, 1);
  if (!moved) return next;
  const adjusted = fromChildIndex < toChildIndex ? toChildIndex - 1 : toChildIndex;
  group.children.splice(Math.max(0, Math.min(group.children.length, adjusted)), 0, moved);
  return next;
}

export function nestAdminItemIntoGroup(
  list: readonly AdminMenuItemConfig[],
  itemIndex: number,
  targetGroupIndex: number,
  insertAt?: number,
): AdminMenuItemConfig[] {
  if (itemIndex === targetGroupIndex) return cloneList(list);
  const next = cloneList(list);
  const leaf = next[itemIndex];
  const group = next[targetGroupIndex];
  if (leaf?.kind !== "item" || group?.kind !== "group") return next;
  if ((group.children?.length ?? 0) >= MAX_ADMIN_MENU_GROUP_CHILDREN) return next;
  const [moved] = next.splice(itemIndex, 1);
  if (moved?.kind !== "item") return next;
  const adjustedGroupIdx = itemIndex < targetGroupIndex ? targetGroupIndex - 1 : targetGroupIndex;
  const target = next[adjustedGroupIdx];
  if (target?.kind !== "group") return cloneList(list);
  const children = target.children ?? [];
  const pos =
    insertAt === undefined ? children.length : Math.max(0, Math.min(children.length, insertAt));
  children.splice(pos, 0, moved);
  target.children = children;
  return next;
}

export function extractAdminChildToTopLevel(
  list: readonly AdminMenuItemConfig[],
  groupIndex: number,
  childIndex: number,
  insertAtIndex: number,
): AdminMenuItemConfig[] {
  const next = cloneList(list);
  const group = next[groupIndex];
  if (group?.kind !== "group" || !group.children) return next;
  if (childIndex < 0 || childIndex >= group.children.length) return next;
  const [moved] = group.children.splice(childIndex, 1);
  if (!moved) return next;
  next.splice(Math.max(0, Math.min(next.length, insertAtIndex)), 0, moved);
  return next;
}

export function moveAdminChildToGroup(
  list: readonly AdminMenuItemConfig[],
  fromGroupIndex: number,
  fromChildIndex: number,
  toGroupIndex: number,
  insertAt?: number,
): AdminMenuItemConfig[] {
  if (fromGroupIndex === toGroupIndex) {
    return insertAt === undefined
      ? cloneList(list)
      : moveAdminChildItem(list, fromGroupIndex, fromChildIndex, insertAt);
  }
  const next = cloneList(list);
  const fromGroup = next[fromGroupIndex];
  const toGroup = next[toGroupIndex];
  if (fromGroup?.kind !== "group" || !fromGroup.children || toGroup?.kind !== "group") return next;
  const toChildren = toGroup.children ?? [];
  if (toChildren.length >= MAX_ADMIN_MENU_GROUP_CHILDREN) return next;
  if (fromChildIndex < 0 || fromChildIndex >= fromGroup.children.length) return next;
  const [moved] = fromGroup.children.splice(fromChildIndex, 1);
  if (!moved) return next;
  const pos =
    insertAt === undefined ? toChildren.length : Math.max(0, Math.min(toChildren.length, insertAt));
  toChildren.splice(pos, 0, moved);
  toGroup.children = toChildren;
  return next;
}

export function ungroupAdminMenuItem(
  list: readonly AdminMenuItemConfig[],
  groupIndex: number,
): AdminMenuItemConfig[] {
  const next = cloneList(list);
  const group = next[groupIndex];
  if (group?.kind !== "group") return next;
  next.splice(groupIndex, 1, ...(group.children ?? []));
  return next;
}

export function reorderAdminTopLevelByKeyboard(
  list: readonly AdminMenuItemConfig[],
  fullIndex: number,
  delta: -1 | 1,
): AdminMenuItemConfig[] {
  if (delta === -1 && fullIndex <= 0) return cloneList(list);
  if (delta === 1 && fullIndex >= list.length - 1) return cloneList(list);
  return moveAdminTopLevelItem(list, fullIndex, delta === -1 ? fullIndex - 1 : fullIndex + 2);
}

export function reorderAdminChildByKeyboard(
  list: readonly AdminMenuItemConfig[],
  groupIndex: number,
  childIndex: number,
  delta: -1 | 1,
): AdminMenuItemConfig[] {
  const group = list[groupIndex];
  if (group?.kind !== "group" || !group.children) return cloneList(list);
  if (delta === -1 && childIndex <= 0) return cloneList(list);
  if (delta === 1 && childIndex >= group.children.length - 1) return cloneList(list);
  return moveAdminChildItem(
    list,
    groupIndex,
    childIndex,
    delta === -1 ? childIndex - 1 : childIndex + 2,
  );
}

export function indentAdminItemIntoPreviousGroup(
  list: readonly AdminMenuItemConfig[],
  itemIndex: number,
): AdminMenuItemConfig[] {
  if (list[itemIndex]?.kind !== "item") return cloneList(list);
  for (let i = itemIndex - 1; i >= 0; i -= 1) {
    if (list[i]?.kind === "group") {
      return nestAdminItemIntoGroup(list, itemIndex, i);
    }
  }
  return cloneList(list);
}

export function outdentAdminChildFromGroup(
  list: readonly AdminMenuItemConfig[],
  groupIndex: number,
  childIndex: number,
): AdminMenuItemConfig[] {
  return extractAdminChildToTopLevel(list, groupIndex, childIndex, groupIndex + 1);
}
