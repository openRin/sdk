import {
  type BuiltinNavItemDTO,
  classifyNavIcon,
  type SiteNavItemConfig,
  type SiteNavLeafItemConfig,
  type SupportedLocale,
} from "@openrin/contracts";

export {
  countTotalNavItems,
  extractChildToTopLevel,
  hasFoldDivider,
  indentLeafIntoPreviousGroup,
  insertFoldDivider,
  moveChildItem,
  moveChildToGroup,
  moveTopLevelItem,
  nestLeafIntoGroup,
  outdentChildFromGroup,
  removeFoldDivider,
  reorderChildByKeyboard,
  reorderTopLevelByKeyboard,
  ungroupNavItem,
} from "./nav-tree-ops.ts";

export const MAX_NAV_ITEMS = 50;

export interface DisplayNavRow {
  item: SiteNavItemConfig;
  fullIndex: number;
  parentFullIndex?: number;
  childIndex?: number;
  builtin: BuiltinNavItemDTO | null;
  displayLabel: string;
  pathText: string;
  iconPreviewSrc: string | null;
  children?: DisplayNavRow[];
}

export function isValidNavIconInput(raw: string): boolean {
  const trimmed = raw.trim();
  return !trimmed || classifyNavIcon(trimmed) !== null;
}

export function getNavIconPreviewSrc(raw?: string, svgColor = "#71717a"): string | null {
  const classified = classifyNavIcon(raw);
  if (!classified) return null;
  if (classified.kind === "url") return classified.url;
  const svgWithXmlns = /\bxmlns\s*=/i.test(classified.svg)
    ? classified.svg
    : classified.svg.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  const previewSvg = svgWithXmlns.replace(/\bcurrentColor\b/gi, svgColor);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewSvg)}`;
}

function cloneLeafNavEntry(item: SiteNavLeafItemConfig): SiteNavLeafItemConfig {
  return { ...item, ...(item.labels ? { labels: { ...item.labels } } : {}) };
}

function cloneNavEntry(item: SiteNavItemConfig): SiteNavItemConfig {
  return {
    ...item,
    ...(item.labels ? { labels: { ...item.labels } } : {}),
    ...(item.children ? { children: item.children.map(cloneLeafNavEntry) } : {}),
  };
}

export function buildFullNavConfigList(
  navigation: readonly SiteNavItemConfig[] | null,
  builtins: readonly BuiltinNavItemDTO[],
): SiteNavItemConfig[] {
  const seenTargets = new Set<string>();
  const merged: SiteNavItemConfig[] = [];
  let hasDivider = false;

  const trackTargets = (item: SiteNavItemConfig) => {
    if (item.kind === "builtin" && item.target) {
      seenTargets.add(item.target);
    } else if (item.kind === "group" && item.children) {
      for (const child of item.children) {
        if (child.kind === "builtin" && child.target) {
          seenTargets.add(child.target);
        }
      }
    }
  };

  if (navigation) {
    for (const item of navigation) {
      if (item.kind === "divider") {
        if (hasDivider) continue;
        hasDivider = true;
      }
      trackTargets(item);
      merged.push(cloneNavEntry(item));
    }
  }

  for (const builtin of builtins) {
    if (!seenTargets.has(builtin.target)) {
      merged.push({
        id: `builtin:${builtin.target}`,
        kind: "builtin",
        target: builtin.target,
        visible: true,
      });
    }
  }

  return merged;
}

export function resolveNavDisplayLabel(
  item: SiteNavItemConfig,
  builtin: BuiltinNavItemDTO | null,
  activeLocale: SupportedLocale,
  defaultLocale: SupportedLocale,
): string {
  const anyOverride = Object.values(item.labels ?? {})
    .find((v) => v?.trim())
    ?.trim();
  const override =
    item.labels?.[activeLocale]?.trim() ||
    item.label?.trim() ||
    item.labels?.[defaultLocale]?.trim() ||
    anyOverride;

  if (override) return override;
  if (builtin) {
    return (
      builtin.labels[activeLocale]?.trim() ||
      builtin.labels[defaultLocale]?.trim() ||
      builtin.defaultLabel ||
      builtin.path
    );
  }
  return item.href || item.id;
}

function buildLeafRow(
  item: SiteNavItemConfig,
  fullIndex: number,
  map: ReadonlyMap<string, BuiltinNavItemDTO>,
  activeLocale: SupportedLocale,
  defaultLocale: SupportedLocale,
  parentFullIndex?: number,
  childIndex?: number,
): DisplayNavRow | null {
  if (item.kind === "builtin") {
    const builtin = item.target ? (map.get(item.target) ?? null) : null;
    if (!builtin) return null;
    return {
      item,
      fullIndex,
      ...(parentFullIndex !== undefined ? { parentFullIndex, childIndex } : {}),
      builtin,
      displayLabel: resolveNavDisplayLabel(item, builtin, activeLocale, defaultLocale),
      pathText: builtin.path,
      iconPreviewSrc: getNavIconPreviewSrc(item.icon),
    };
  }
  return {
    item,
    fullIndex,
    ...(parentFullIndex !== undefined ? { parentFullIndex, childIndex } : {}),
    builtin: null,
    displayLabel: resolveNavDisplayLabel(item, null, activeLocale, defaultLocale),
    pathText: item.href ?? "",
    iconPreviewSrc: getNavIconPreviewSrc(item.icon),
  };
}

export function buildDisplayNavRows(
  fullList: readonly SiteNavItemConfig[],
  builtins: readonly BuiltinNavItemDTO[],
  activeLocale: SupportedLocale,
  defaultLocale: SupportedLocale,
): DisplayNavRow[] {
  const map = new Map(builtins.map((item) => [item.target, item]));
  const rows: DisplayNavRow[] = [];

  for (let i = 0; i < fullList.length; i += 1) {
    const item = fullList[i];
    if (!item) continue;
    if (item.kind === "divider") {
      rows.push({
        item,
        fullIndex: i,
        builtin: null,
        displayLabel: "",
        pathText: "",
        iconPreviewSrc: null,
      });
      continue;
    }
    if (item.kind === "group") {
      const childRows: DisplayNavRow[] = [];
      for (let j = 0; j < (item.children?.length ?? 0); j += 1) {
        const child = item.children![j];
        const row = child ? buildLeafRow(child, j, map, activeLocale, defaultLocale, i, j) : null;
        if (row) childRows.push(row);
      }
      rows.push({
        item,
        fullIndex: i,
        builtin: null,
        pathText: "",
        displayLabel: resolveNavDisplayLabel(item, null, activeLocale, defaultLocale),
        iconPreviewSrc: getNavIconPreviewSrc(item.icon),
        children: childRows,
      });
      continue;
    }
    const row = buildLeafRow(item, i, map, activeLocale, defaultLocale);
    if (row) rows.push(row);
  }
  return rows;
}

function collectNavIds(items: readonly SiteNavItemConfig[], ids: Set<string>) {
  for (const item of items) {
    ids.add(item.id);
    if (item.children) collectNavIds(item.children, ids);
  }
}

function createPrefixedNavId(existing: readonly SiteNavItemConfig[], prefix: string): string {
  const ids = new Set<string>();
  collectNavIds(existing, ids);
  const base =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? `${prefix}:${crypto.randomUUID().slice(0, 8)}`
      : `${prefix}:${Date.now().toString(36)}`;
  if (!ids.has(base)) return base;
  let suffix = 2;
  while (ids.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function createCustomNavId(existing: readonly SiteNavItemConfig[]): string {
  return createPrefixedNavId(existing, "custom");
}

export function createGroupNavId(existing: readonly SiteNavItemConfig[]): string {
  return createPrefixedNavId(existing, "group");
}

export function cleanLocaleLabels(
  raw: Record<string, string>,
): Partial<Record<SupportedLocale, string>> | undefined {
  const out: Partial<Record<SupportedLocale, string>> = {};
  let count = 0;
  for (const [loc, val] of Object.entries(raw)) {
    const trimmed = val.trim();
    if (trimmed) {
      out[loc as SupportedLocale] = trimmed;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

export interface NavItemDraftInput {
  item: SiteNavItemConfig | null;
  kind?: "builtin" | "custom" | "group";
  builtin: BuiltinNavItemDTO | null;
  href: string;
  label: string;
  localeLabels: Record<string, string>;
  icon: string;
  activeIcon?: string;
  iconOnly: boolean;
  tooltip: string;
  external: boolean;
  visible: boolean;
}

export function buildSavedNavItem(draft: NavItemDraftInput): SiteNavItemConfig {
  const effectiveKind = draft.kind ?? draft.item?.kind ?? "custom";
  const trimmedLabel = draft.label.trim();
  const labels = cleanLocaleLabels(draft.localeLabels);
  const trimmedIcon = draft.icon.trim();
  const trimmedActiveIcon = draft.activeIcon?.trim() ?? "";
  const trimmedTooltip = draft.tooltip.trim();
  const presentation = {
    ...(trimmedIcon ? { icon: trimmedIcon } : {}),
    ...(trimmedIcon && trimmedActiveIcon ? { activeIcon: trimmedActiveIcon } : {}),
    ...(trimmedIcon && draft.iconOnly ? { iconOnly: true } : {}),
    ...(trimmedTooltip ? { tooltip: trimmedTooltip } : {}),
  };

  if (effectiveKind === "group") {
    return {
      id: draft.item?.id ?? "",
      kind: "group",
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      ...(labels ? { labels } : {}),
      visible: draft.visible,
      ...presentation,
      children: draft.item?.children ? draft.item.children.map(cloneLeafNavEntry) : [],
    };
  }

  if (effectiveKind === "builtin") {
    return {
      id: draft.item?.id ?? "",
      kind: "builtin",
      target: draft.item?.target ?? draft.builtin?.target,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      ...(labels ? { labels } : {}),
      visible: draft.visible,
      ...presentation,
    };
  }

  return {
    id: draft.item?.id ?? "",
    kind: "custom",
    href: draft.href.trim(),
    ...(trimmedLabel ? { label: trimmedLabel } : {}),
    ...(labels ? { labels } : {}),
    visible: draft.visible,
    ...(draft.external ? { external: true } : {}),
    ...presentation,
  };
}
