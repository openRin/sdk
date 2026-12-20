import {
  MAX_NAV_GROUP_CHILDREN,
  NAV_FOLD_DIVIDER_ID,
  type SiteNavItemConfig,
  type SiteNavLeafItemConfig,
} from "@openrin/contracts";

function cloneLeaf(item: SiteNavLeafItemConfig): SiteNavLeafItemConfig {
  return { ...item, ...(item.labels ? { labels: { ...item.labels } } : {}) };
}

function cloneItem(item: SiteNavItemConfig): SiteNavItemConfig {
  return {
    ...item,
    ...(item.labels ? { labels: { ...item.labels } } : {}),
    ...(item.children ? { children: item.children.map(cloneLeaf) } : {}),
  };
}

function cloneList(list: readonly SiteNavItemConfig[]): SiteNavItemConfig[] {
  return list.map(cloneItem);
}

function isLeaf(item: SiteNavItemConfig | undefined): item is SiteNavLeafItemConfig {
  return Boolean(item && (item.kind === "builtin" || item.kind === "custom"));
}

export function hasFoldDivider(list: readonly SiteNavItemConfig[]): boolean {
  return list.some((item) => item.kind === "divider");
}

export function countTotalNavItems(list: readonly SiteNavItemConfig[]): number {
  let count = 0;
  for (const item of list) {
    count += 1;
    if (item.kind === "group" && item.children) {
      count += item.children.length;
    }
  }
  return count;
}

export function insertFoldDivider(list: readonly SiteNavItemConfig[]): SiteNavItemConfig[] {
  if (hasFoldDivider(list)) return cloneList(list);
  const next = cloneList(list);
  let visibleCount = 0;
  let insertAt = next.length;
  for (let i = 0; i < next.length; i += 1) {
    const item = next[i]!;
    if (item.kind !== "divider" && item.visible) {
      visibleCount += 1;
      if (visibleCount === 5) {
        insertAt = i + 1;
        break;
      }
    }
  }
  next.splice(insertAt, 0, {
    id: NAV_FOLD_DIVIDER_ID,
    kind: "divider",
    visible: true,
  });
  return next;
}

export function removeFoldDivider(list: readonly SiteNavItemConfig[]): SiteNavItemConfig[] {
  return cloneList(list.filter((item) => item.kind !== "divider"));
}

export function moveTopLevelItem(
  list: readonly SiteNavItemConfig[],
  fromIndex: number,
  toIndex: number,
): SiteNavItemConfig[] {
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
  const clamped = Math.max(0, Math.min(next.length, adjusted));
  next.splice(clamped, 0, moved);
  return next;
}

export function moveChildItem(
  list: readonly SiteNavItemConfig[],
  groupIndex: number,
  fromChildIndex: number,
  toChildIndex: number,
): SiteNavItemConfig[] {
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
  const clamped = Math.max(0, Math.min(group.children.length, adjusted));
  group.children.splice(clamped, 0, moved);
  return next;
}

export function nestLeafIntoGroup(
  list: readonly SiteNavItemConfig[],
  leafIndex: number,
  targetGroupIndex: number,
  insertAt?: number,
): SiteNavItemConfig[] {
  if (leafIndex === targetGroupIndex) return cloneList(list);
  const next = cloneList(list);
  const leaf = next[leafIndex];
  const group = next[targetGroupIndex];
  if (!isLeaf(leaf) || !group || group.kind !== "group") return next;
  const children = group.children ?? [];
  if (children.length >= MAX_NAV_GROUP_CHILDREN) return next;
  const [moved] = next.splice(leafIndex, 1);
  if (!isLeaf(moved)) return next;
  const adjustedGroupIdx = leafIndex < targetGroupIndex ? targetGroupIndex - 1 : targetGroupIndex;
  const target = next[adjustedGroupIdx];
  if (target?.kind !== "group") return cloneList(list);
  const targetChildren = target.children ?? [];
  const pos =
    insertAt === undefined
      ? targetChildren.length
      : Math.max(0, Math.min(targetChildren.length, insertAt));
  targetChildren.splice(pos, 0, moved);
  target.children = targetChildren;
  return next;
}

export function extractChildToTopLevel(
  list: readonly SiteNavItemConfig[],
  groupIndex: number,
  childIndex: number,
  insertAtIndex: number,
): SiteNavItemConfig[] {
  const next = cloneList(list);
  const group = next[groupIndex];
  if (group?.kind !== "group" || !group.children) return next;
  if (childIndex < 0 || childIndex >= group.children.length) return next;
  const [moved] = group.children.splice(childIndex, 1);
  if (!moved) return next;
  const clamped = Math.max(0, Math.min(next.length, insertAtIndex));
  next.splice(clamped, 0, moved);
  return next;
}

export function moveChildToGroup(
  list: readonly SiteNavItemConfig[],
  fromGroupIndex: number,
  fromChildIndex: number,
  toGroupIndex: number,
  insertAt?: number,
): SiteNavItemConfig[] {
  if (fromGroupIndex === toGroupIndex) {
    return insertAt === undefined
      ? cloneList(list)
      : moveChildItem(list, fromGroupIndex, fromChildIndex, insertAt);
  }
  const next = cloneList(list);
  const fromGroup = next[fromGroupIndex];
  const toGroup = next[toGroupIndex];
  if (fromGroup?.kind !== "group" || !fromGroup.children || !toGroup || toGroup.kind !== "group") {
    return next;
  }
  const toChildren = toGroup.children ?? [];
  if (toChildren.length >= MAX_NAV_GROUP_CHILDREN) return next;
  if (fromChildIndex < 0 || fromChildIndex >= fromGroup.children.length) return next;
  const [moved] = fromGroup.children.splice(fromChildIndex, 1);
  if (!moved) return next;
  const pos =
    insertAt === undefined ? toChildren.length : Math.max(0, Math.min(toChildren.length, insertAt));
  toChildren.splice(pos, 0, moved);
  toGroup.children = toChildren;
  return next;
}

export function ungroupNavItem(
  list: readonly SiteNavItemConfig[],
  groupIndex: number,
): SiteNavItemConfig[] {
  const next = cloneList(list);
  const group = next[groupIndex];
  if (group?.kind !== "group") return next;
  const children = group.children ?? [];
  next.splice(groupIndex, 1, ...children);
  return next;
}

export function reorderTopLevelByKeyboard(
  list: readonly SiteNavItemConfig[],
  fullIndex: number,
  delta: -1 | 1,
): SiteNavItemConfig[] {
  const target = delta === -1 ? fullIndex - 1 : fullIndex + 2;
  if (delta === -1 && fullIndex <= 0) return cloneList(list);
  if (delta === 1 && fullIndex >= list.length - 1) return cloneList(list);
  return moveTopLevelItem(list, fullIndex, target);
}

export function reorderChildByKeyboard(
  list: readonly SiteNavItemConfig[],
  groupIndex: number,
  childIndex: number,
  delta: -1 | 1,
): SiteNavItemConfig[] {
  const group = list[groupIndex];
  if (group?.kind !== "group" || !group.children) return cloneList(list);
  if (delta === -1 && childIndex <= 0) return cloneList(list);
  if (delta === 1 && childIndex >= group.children.length - 1) return cloneList(list);
  const target = delta === -1 ? childIndex - 1 : childIndex + 2;
  return moveChildItem(list, groupIndex, childIndex, target);
}

export function indentLeafIntoPreviousGroup(
  list: readonly SiteNavItemConfig[],
  leafIndex: number,
): SiteNavItemConfig[] {
  const leaf = list[leafIndex];
  if (!isLeaf(leaf)) return cloneList(list);
  for (let i = leafIndex - 1; i >= 0; i -= 1) {
    const candidate = list[i]!;
    if (candidate.kind === "divider") break;
    if (candidate.kind === "group") {
      return nestLeafIntoGroup(list, leafIndex, i);
    }
  }
  return cloneList(list);
}

export function outdentChildFromGroup(
  list: readonly SiteNavItemConfig[],
  groupIndex: number,
  childIndex: number,
): SiteNavItemConfig[] {
  return extractChildToTopLevel(list, groupIndex, childIndex, groupIndex + 1);
}
