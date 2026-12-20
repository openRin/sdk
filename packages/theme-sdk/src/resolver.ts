import {
  classifyNavIcon,
  isSafeNavHref,
  LOCALE_LABELS,
  normalizeNavPath,
  type PublicSiteConfig,
  type SiteNavItemConfig,
  type SupportedLocale,
  type ThemeMetadata,
  type ThemeSettingsSchema,
  type ThemeSettingValues,
} from "@openrin/contracts/lite";
import type { TranslateFn } from "@openrin/i18n/async";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { RinTheme, ThemeLocaleLink, ThemeNavItem } from "./types.ts";

export function resolveActiveTheme<TTheme extends ThemeMetadata>(
  themes: readonly TTheme[],
  activeThemeId: string,
): TTheme {
  if (themes.length === 0) {
    throw new Error("At least one RinTheme must be registered.");
  }
  const found = themes.find((theme) => theme.id === activeThemeId);
  return found ?? themes[0]!;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export function resolveThemeSettings(
  schema: ThemeSettingsSchema,
  rawOverrides?: ThemeSettingValues | null,
): ThemeSettingValues {
  const resolved: ThemeSettingValues = {};
  for (const field of schema) {
    const candidate = rawOverrides?.[field.key];
    if (candidate === undefined) {
      resolved[field.key] = field.defaultValue;
      continue;
    }

    switch (field.type) {
      case "boolean":
        resolved[field.key] = typeof candidate === "boolean" ? candidate : field.defaultValue;
        break;
      case "number":
        resolved[field.key] =
          typeof candidate === "number" && Number.isFinite(candidate)
            ? candidate
            : field.defaultValue;
        break;
      case "color":
        resolved[field.key] =
          typeof candidate === "string" && HEX_COLOR_RE.test(candidate.trim())
            ? candidate.trim()
            : field.defaultValue;
        break;
      case "select":
        resolved[field.key] =
          typeof candidate === "string" && field.options.some((opt) => opt.value === candidate)
            ? candidate
            : field.defaultValue;
        break;
      default:
        resolved[field.key] = typeof candidate === "string" ? candidate : field.defaultValue;
        break;
    }
  }
  return resolved;
}

export function toThemeMetadata(theme: RinTheme): ThemeMetadata {
  return {
    id: theme.id,
    name: theme.name,
    version: theme.version,
    description: theme.description,
    author: theme.author,
    ...(theme.builtInThemeToggle ? { builtInThemeToggle: true } : {}),
    settingsSchema: theme.settingsSchema,
  };
}

export interface ThemePluginNavItem {
  id?: string;
  label: string;
  path: string;
  activePatterns?: readonly RegExp[];
  external?: boolean;
}

function resolveNavPresentation(
  label: string,
  entry?: SiteNavItemConfig,
  active = false,
): Pick<
  ThemeNavItem,
  "iconSvg" | "iconUrl" | "activeIconSvg" | "activeIconUrl" | "iconOnly" | "tooltip"
> {
  const classified = classifyNavIcon(entry?.icon);
  const classifiedActive = classified ? classifyNavIcon(entry?.activeIcon) : null;
  const effective = active && classifiedActive ? classifiedActive : classified;
  const iconSvg = effective?.kind === "svg" ? effective.svg : undefined;
  const iconUrl = effective?.kind === "url" ? effective.url : undefined;
  const activeIconSvg = classifiedActive?.kind === "svg" ? classifiedActive.svg : undefined;
  const activeIconUrl = classifiedActive?.kind === "url" ? classifiedActive.url : undefined;
  const hasIcon = Boolean(classified);
  const iconOnly = hasIcon && Boolean(entry?.iconOnly);
  const rawTooltip = entry?.tooltip?.trim();
  const tooltip = rawTooltip || (iconOnly ? label : undefined);
  return {
    ...(iconSvg ? { iconSvg } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(activeIconSvg ? { activeIconSvg } : {}),
    ...(activeIconUrl ? { activeIconUrl } : {}),
    ...(iconOnly ? { iconOnly: true } : {}),
    ...(tooltip ? { tooltip } : {}),
  };
}

export function buildThemeNavItems(
  site: PublicSiteConfig,
  locale: SupportedLocale,
  strippedPath: string,
  _t: TranslateFn,
  pluginNavItems: readonly ThemePluginNavItem[] = [],
): ThemeNavItem[] {
  const defaultLocale = site.i18n.defaultLocale;

  const pluginByKey = new Map<string, ThemePluginNavItem>();
  const pluginOrdered: Array<{ key: string; item: ThemePluginNavItem }> = [];
  for (const item of pluginNavItems) {
    const key = item.id ?? normalizeNavPath(item.path);
    if (!pluginByKey.has(key)) {
      pluginByKey.set(key, item);
      pluginOrdered.push({ key, item });
    }
  }

  const toBuiltinNavItem = (
    pluginItem: ThemePluginNavItem,
    entry?: SiteNavItemConfig,
  ): ThemeNavItem => {
    const cleanPath = normalizeNavPath(pluginItem.path);
    const href = buildLocalizedPath(cleanPath, locale, defaultLocale);
    const matchesPattern = pluginItem.activePatterns?.some((re) => re.test(strippedPath)) ?? false;
    const active =
      strippedPath === cleanPath ||
      (cleanPath !== "/" && strippedPath.startsWith(`${cleanPath}/`)) ||
      matchesPattern;
    const label =
      entry?.labels?.[locale] || entry?.labels?.[defaultLocale] || entry?.label || pluginItem.label;
    const external = entry?.external ?? pluginItem.external;
    return {
      label,
      href,
      active,
      ...(external !== undefined ? { external } : {}),
      ...resolveNavPresentation(label, entry, active),
    };
  };

  if (!Array.isArray(site.navigation)) {
    const items: ThemeNavItem[] = [];
    for (const { item } of pluginOrdered) {
      const navItem = toBuiltinNavItem(item);
      if (items.some((existing) => existing.href === navItem.href)) continue;
      items.push(navItem);
    }
    return items;
  }

  const items: ThemeNavItem[] = [];
  const seenBuiltinKeys = new Set<string>();
  let afterDivider = false;

  const resolveLeafEntry = (entry: SiteNavItemConfig): ThemeNavItem | null => {
    if (entry.kind === "builtin") {
      const rawKey = entry.target ?? entry.id;
      const key = rawKey.startsWith("/") ? normalizeNavPath(rawKey) : rawKey;
      if (seenBuiltinKeys.has(key)) return null;
      seenBuiltinKeys.add(key);
      if (!entry.visible) return null;
      const pluginItem = pluginByKey.get(key);
      if (!pluginItem) return null;
      return toBuiltinNavItem(pluginItem, entry);
    }

    if (entry.kind === "custom") {
      if (!entry.visible || !entry.href || !isSafeNavHref(entry.href)) return null;
      const rawHref = entry.href.trim();
      const label =
        entry.labels?.[locale] || entry.labels?.[defaultLocale] || entry.label || rawHref;
      const external = Boolean(entry.external);

      if (rawHref.startsWith("/")) {
        const suffixIdx = rawHref.search(/[?#]/);
        const rawPathPart = suffixIdx === -1 ? rawHref : rawHref.slice(0, suffixIdx);
        const suffix = suffixIdx === -1 ? "" : rawHref.slice(suffixIdx);
        const cleanPath = normalizeNavPath(rawPathPart);
        const href = `${buildLocalizedPath(cleanPath, locale, defaultLocale)}${suffix}`;
        const active =
          strippedPath === cleanPath ||
          (cleanPath !== "/" && strippedPath.startsWith(`${cleanPath}/`));
        const presentation = resolveNavPresentation(label, entry, active);
        return { label, href, active, external, ...presentation };
      }
      const presentation = resolveNavPresentation(label, entry, false);
      return { label, href: rawHref, active: false, external, ...presentation };
    }

    return null;
  };

  for (const entry of site.navigation) {
    if (entry.kind === "divider") {
      if (entry.visible !== false) afterDivider = true;
      continue;
    }

    if (entry.kind === "group") {
      const resolvedChildren: ThemeNavItem[] = [];
      for (const child of entry.children ?? []) {
        const resolved = resolveLeafEntry(child);
        if (resolved && entry.visible) resolvedChildren.push(resolved);
      }
      if (!entry.visible || resolvedChildren.length === 0) continue;
      const label =
        entry.labels?.[locale] || entry.labels?.[defaultLocale] || entry.label || entry.id;
      const active = resolvedChildren.some((c) => Boolean(c.active));
      items.push({
        label,
        href: "",
        active,
        children: resolvedChildren,
        ...(afterDivider ? { folded: true } : {}),
        ...resolveNavPresentation(label, entry, active),
      });
      continue;
    }

    const resolved = resolveLeafEntry(entry);
    if (!resolved) continue;
    items.push(afterDivider ? { ...resolved, folded: true } : resolved);
  }

  for (const { key, item } of pluginOrdered) {
    if (seenBuiltinKeys.has(key)) continue;
    const navItem = toBuiltinNavItem(item);
    if (items.some((existing) => existing.href === navItem.href)) continue;
    items.push(afterDivider ? { ...navItem, folded: true } : navItem);
  }

  return items;
}

export function buildThemeLocaleLinks(
  site: PublicSiteConfig,
  activeLocale: SupportedLocale,
  strippedPath: string,
): ThemeLocaleLink[] {
  return site.i18n.enabledLocales.map((locale) => ({
    locale,
    label: LOCALE_LABELS[locale],
    href: buildLocalizedPath(strippedPath, locale, site.i18n.defaultLocale),
    active: locale === activeLocale,
  }));
}

export interface PaginationHrefOptions {
  basePath?: string;
  locale: SupportedLocale;
  defaultLocale: SupportedLocale;
}

export function buildPaginationHref(page: number, options: PaginationHrefOptions): string {
  const safePage = Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1;
  const strippedBase = (options.basePath ?? "/")
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
  const normalizedBase = strippedBase ? `/${strippedBase}` : "/";
  const targetPath =
    safePage <= 1
      ? normalizedBase
      : normalizedBase === "/"
        ? `/page/${safePage}`
        : `${normalizedBase}/page/${safePage}`;
  return buildLocalizedPath(targetPath, options.locale, options.defaultLocale);
}
