import type { SupportedLocale } from "../i18n/locale-constants.ts";

export type SiteNavItemKind = "builtin" | "custom";

export interface SiteNavItemConfig {
  id: string;
  kind: SiteNavItemKind;
  target?: string;
  href?: string;
  label?: string;
  labels?: Partial<Record<SupportedLocale, string>>;
  visible: boolean;
  external?: boolean;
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
