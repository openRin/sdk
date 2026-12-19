import {
  type AuthMethodPublicDTO,
  ROLE_PERMISSIONS,
  ROLES,
  type RoleDTO,
  resolveLocalizedMetadata,
} from "@openrin/contracts";
import {
  Fingerprint,
  Github,
  Gitlab,
  Globe,
  KeyRound,
  LayoutGrid,
  Link2,
  Lock,
  LogIn,
  Mail,
  MessageCircle,
  Shield,
} from "lucide-vue-next";
import type { Component } from "vue";

export type TryTranslate = (key: string) => string | undefined;

export const FALLBACK_ROLES: readonly RoleDTO[] = ROLES.map((id, index) => ({
  id,
  name: id.charAt(0).toUpperCase() + id.slice(1),
  permissions: ROLE_PERMISSIONS[id],
  builtin: true,
  order: index * 10,
}));

const AUTH_ICON_MAP: Record<string, Component> = {
  github: Github,
  gitlab: Gitlab,
  google: Globe,
  microsoft: LayoutGrid,
  discord: MessageCircle,
  fingerprint: Fingerprint,
  passkey: Fingerprint,
  mail: Mail,
  "magic-link": Mail,
  shield: Shield,
  oidc: Shield,
  key: KeyRound,
  "key-round": KeyRound,
  lock: Lock,
  globe: Globe,
  link: Link2,
};

export function resolveAuthMethodIcon(
  method?: Pick<AuthMethodPublicDTO, "id" | "icon" | "kind"> | null,
  fallback: Component = LogIn,
): Component {
  if (!method) return fallback;
  const candidates = [method.icon, method.id, method.kind];
  for (const key of candidates) {
    if (!key) continue;
    const matched = AUTH_ICON_MAP[key.toLowerCase()];
    if (matched) return matched;
  }
  return fallback;
}

export function resolveAuthMethodLabel(
  method: Pick<AuthMethodPublicDTO, "label" | "i18n">,
  locale: string,
): string {
  return resolveLocalizedMetadata(
    { name: method.label, description: "", i18n: method.i18n },
    locale,
  ).name;
}

export function formatProviderFallback(provider: string): string {
  if (!provider) return provider;
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

export function resolveRoleDtoLabel(
  role: Pick<RoleDTO, "id" | "name" | "description" | "i18n">,
  locale: string,
  tryT: TryTranslate,
): string {
  const translated = tryT(`adminUsers.role_${role.id}`);
  if (translated !== undefined) return translated;
  const localized = resolveLocalizedMetadata(
    { name: role.name || role.id, description: role.description ?? "", i18n: role.i18n },
    locale,
  ).name;
  return localized || role.id;
}

export function resolveRoleIdLabel(
  roleId: string,
  roles: readonly RoleDTO[],
  locale: string,
  tryT: TryTranslate,
): string {
  const translated = tryT(`adminUsers.role_${roleId}`);
  if (translated !== undefined) return translated;
  const matched = roles.find((r) => r.id === roleId);
  if (matched) {
    return resolveRoleDtoLabel(matched, locale, tryT);
  }
  return roleId;
}

export function resolveRoleIdDescription(
  roleId: string,
  roles: readonly RoleDTO[],
  locale: string,
  tryT: TryTranslate,
): string {
  const translated = tryT(`adminUsers.roleDesc_${roleId}`);
  if (translated !== undefined) return translated;
  const matched = roles.find((r) => r.id === roleId);
  if (!matched) return "";
  return resolveLocalizedMetadata(
    {
      name: matched.name || matched.id,
      description: matched.description ?? "",
      i18n: matched.i18n,
    },
    locale,
  ).description;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars in redirect targets
const REDIRECT_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function isSafeRelativeRedirect(raw: string): boolean {
  return (
    raw.startsWith("/") &&
    !raw.startsWith("//") &&
    !raw.includes("\\") &&
    !REDIRECT_CONTROL_CHAR_RE.test(raw)
  );
}

export function appendRedirectParam(url: string, redirectPath: string): string {
  const safeTarget = isSafeRelativeRedirect(redirectPath) ? redirectPath : "/admin/";
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}redirect=${encodeURIComponent(safeTarget)}`;
}
