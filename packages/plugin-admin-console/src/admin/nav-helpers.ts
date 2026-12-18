import type { BuiltinNavItemDTO, SiteNavItemConfig, SupportedLocale } from "@openrin/contracts";

export const MAX_NAV_ITEMS = 50;

export interface DisplayNavRow {
  item: SiteNavItemConfig;
  fullIndex: number;
  builtin: BuiltinNavItemDTO | null;
  displayLabel: string;
  pathText: string;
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
      });
    } else {
      rows.push({
        item,
        fullIndex: i,
        builtin: null,
        displayLabel: resolveNavDisplayLabel(item, null, activeLocale, defaultLocale),
        pathText: item.href ?? "",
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
