import type { SupportedLocale } from "../i18n/locale-constants.ts";

export type SiteNavLeafItemKind = "builtin" | "custom";
export type SiteNavItemKind = SiteNavLeafItemKind | "group" | "divider";

export const NAV_FOLD_DIVIDER_ID = "divider:fold";
export const MAX_NAV_GROUP_CHILDREN = 20;
export const MAX_NAV_ICON_LENGTH = 4096;
export const MAX_NAV_TOOLTIP_LENGTH = 160;

export type ClassifiedNavIcon =
  { readonly kind: "svg"; readonly svg: string } | { readonly kind: "url"; readonly url: string };

export interface SiteNavLeafItemConfig {
  id: string;
  kind: SiteNavLeafItemKind;
  target?: string;
  href?: string;
  label?: string;
  labels?: Partial<Record<SupportedLocale, string>>;
  visible: boolean;
  external?: boolean;
  readonly icon?: string;
  readonly activeIcon?: string;
  readonly iconOnly?: boolean;
  readonly tooltip?: string;
}

export interface SiteNavItemConfig {
  id: string;
  kind: SiteNavItemKind;
  target?: string;
  href?: string;
  label?: string;
  labels?: Partial<Record<SupportedLocale, string>>;
  visible: boolean;
  external?: boolean;
  readonly icon?: string;
  readonly activeIcon?: string;
  readonly iconOnly?: boolean;
  readonly tooltip?: string;
  children?: SiteNavLeafItemConfig[];
}

export interface BuiltinNavItemDTO {
  target: string;
  path: string;
  labels: Record<string, string>;
  defaultLabel: string;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function normalizeNavPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed || trimmed === "/") {
    return "/";
  }
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const stripped = withLeading.replace(/\/+$/, "");
  return stripped || "/";
}

export function isSafeNavHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || hasControlChar(trimmed)) {
    return false;
  }
  if (trimmed.startsWith("/")) {
    return !trimmed.startsWith("//") && !trimmed.startsWith("/\\");
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return true;
    }
    if (parsed.protocol === "mailto:") {
      return parsed.pathname.trim().length > 0;
    }
    return false;
  } catch {
    return false;
  }
}

export function classifyNavIcon(raw?: string): ClassifiedNavIcon | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_NAV_ICON_LENGTH) {
    return null;
  }
  if (/^<svg(?:\s|>|\/)/i.test(trimmed)) {
    return { kind: "svg", svg: trimmed };
  }
  if (hasControlChar(trimmed) || /\s/.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
      return null;
    }
    return { kind: "url", url: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return { kind: "url", url: trimmed };
    }
    return null;
  } catch {
    return null;
  }
}
