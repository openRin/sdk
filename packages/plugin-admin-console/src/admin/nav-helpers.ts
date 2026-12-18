import {
  type BuiltinNavItemDTO,
  classifyNavIcon,
  type SiteNavItemConfig,
  type SupportedLocale,
} from "@openrin/contracts";

export const MAX_NAV_ITEMS = 50;

export interface DisplayNavRow {
  item: SiteNavItemConfig;
  fullIndex: number;
  builtin: BuiltinNavItemDTO | null;
  displayLabel: string;
  pathText: string;
  iconPreviewSrc: string | null;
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

export function buildFullNavConfigList(
  navigation: readonly SiteNavItemConfig[] | null,
  builtins: readonly BuiltinNavItemDTO[],
): SiteNavItemConfig[] {
  const seenTargets = new Set<string>();
  const merged: SiteNavItemConfig[] = [];

  if (navigation) {
    for (const item of navigation) {
      if (item.kind === "builtin" && item.target) {
        seenTargets.add(item.target);
      }
      merged.push({
        ...item,
        ...(item.labels ? { labels: { ...item.labels } } : {}),
      });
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
    if (item.kind === "builtin") {
      const builtin = item.target ? (map.get(item.target) ?? null) : null;
      if (!builtin) continue;
      rows.push({
        item,
        fullIndex: i,
        builtin,
        displayLabel: resolveNavDisplayLabel(item, builtin, activeLocale, defaultLocale),
        pathText: builtin.path,
        iconPreviewSrc: getNavIconPreviewSrc(item.icon),
      });
    } else {
      rows.push({
        item,
        fullIndex: i,
        builtin: null,
        displayLabel: resolveNavDisplayLabel(item, null, activeLocale, defaultLocale),
        pathText: item.href ?? "",
        iconPreviewSrc: getNavIconPreviewSrc(item.icon),
      });
    }
  }
  return rows;
}

export function createCustomNavId(existing: readonly SiteNavItemConfig[]): string {
  const ids = new Set(existing.map((item) => item.id));
  const base =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? `custom:${crypto.randomUUID().slice(0, 8)}`
      : `custom:${Date.now().toString(36)}`;
  if (!ids.has(base)) return base;
  let suffix = 2;
  while (ids.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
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

  if (draft.item?.kind === "builtin") {
    return {
      id: draft.item.id,
      kind: "builtin",
      target: draft.item.target ?? draft.builtin?.target,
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
