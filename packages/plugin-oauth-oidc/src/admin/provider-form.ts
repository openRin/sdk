import {
  Github,
  Gitlab,
  Globe,
  KeyRound,
  LayoutGrid,
  Link2,
  Lock,
  MessageCircle,
  Shield,
} from "lucide-vue-next";
import type { Component } from "vue";
import type { OAuthOidcTranslationKey } from "../i18n/index.ts";
import { getOAuthPreset } from "../lib/presets.ts";
import {
  type AdminGenericOAuthProvider,
  type GenericOAuthPresetId,
  isReservedProviderId,
  PROVIDER_ID_PATTERN,
} from "../lib/types.ts";
import { isSafeHttpsUrl } from "../lib/url-safety.ts";

export interface ProviderDraft {
  id: string;
  name: string;
  preset: GenericOAuthPresetId;
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  hasClientSecret: boolean;
  clearClientSecret: boolean;
  issuerUrl: string;
  authorizationUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  scopes: string;
  usePkce: boolean;
  tokenAuthMethod: "client_secret_post" | "client_secret_basic";
  claimIdField: string;
  claimUsernameField: string;
  claimDisplayNameField: string;
  claimEmailField: string;
  claimAvatarField: string;
  allowSignUp: boolean;
  defaultRole: "member" | "author" | "editor" | "admin";
  icon: string;
  order: number;
}

const ICON_COMPONENTS: Record<string, Component> = {
  github: Github,
  google: Globe,
  microsoft: LayoutGrid,
  discord: MessageCircle,
  gitlab: Gitlab,
  oidc: Shield,
  shield: Shield,
  key: KeyRound,
  "key-round": KeyRound,
  globe: Globe,
  lock: Lock,
  link: Link2,
};

export const PRESET_LABEL_KEYS: Record<GenericOAuthPresetId, OAuthOidcTranslationKey> = {
  github: "oauthOidc.presetGithub",
  google: "oauthOidc.presetGoogle",
  microsoft: "oauthOidc.presetMicrosoft",
  discord: "oauthOidc.presetDiscord",
  gitlab: "oauthOidc.presetGitlab",
  oidc: "oauthOidc.presetOidc",
  custom: "oauthOidc.presetCustom",
};

export function resolveProviderIcon(iconOrPreset: string): Component {
  return ICON_COMPONENTS[iconOrPreset.trim().toLowerCase()] ?? KeyRound;
}

export function buildCallbackUrl(providerId: string): string {
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://your-site.example.com";
  const slug = providerId.trim().toLowerCase() || "<provider-id>";
  return `${origin}/api/v1/auth/oauth/${slug}/callback`;
}

export function generateUniqueSlug(base: string, existingIds: ReadonlySet<string>): string {
  const cleaned =
    base
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-") || "oidc";
  if (!existingIds.has(cleaned) && !isReservedProviderId(cleaned)) {
    return cleaned;
  }
  for (let i = 2; i <= 99; i++) {
    const candidate = `${cleaned.slice(0, 28)}-${i}`;
    if (!existingIds.has(candidate) && !isReservedProviderId(candidate)) {
      return candidate;
    }
  }
  return `${cleaned.slice(0, 26)}-sso`;
}

export function createDraftFromPreset(
  presetId: GenericOAuthPresetId,
  existingIds: ReadonlySet<string>,
  order: number,
): ProviderDraft {
  const preset = getOAuthPreset(presetId);
  return {
    id: generateUniqueSlug(preset.defaultSlug, existingIds),
    name: preset.name,
    preset: preset.id,
    enabled: true,
    clientId: "",
    clientSecret: "",
    hasClientSecret: false,
    clearClientSecret: false,
    issuerUrl: preset.issuerUrl,
    authorizationUrl: preset.authorizationUrl,
    tokenUrl: preset.tokenUrl,
    userinfoUrl: preset.userinfoUrl,
    scopes: preset.scopes,
    usePkce: preset.usePkce,
    tokenAuthMethod: preset.tokenAuthMethod,
    claimIdField: preset.claimMapping.idField ?? "",
    claimUsernameField: preset.claimMapping.usernameField ?? "",
    claimDisplayNameField: preset.claimMapping.displayNameField ?? "",
    claimEmailField: preset.claimMapping.emailField ?? "",
    claimAvatarField: preset.claimMapping.avatarField ?? "",
    allowSignUp: false,
    defaultRole: "member",
    icon: preset.icon,
    order,
  };
}

export function draftFromProvider(provider: AdminGenericOAuthProvider): ProviderDraft {
  return {
    id: provider.id,
    name: provider.name,
    preset: provider.preset,
    enabled: Boolean(provider.enabled),
    clientId: provider.clientId ?? "",
    clientSecret: provider.clientSecret ?? "",
    hasClientSecret: Boolean(provider.hasClientSecret),
    clearClientSecret: Boolean(provider.clearClientSecret),
    issuerUrl: provider.issuerUrl ?? "",
    authorizationUrl: provider.authorizationUrl ?? "",
    tokenUrl: provider.tokenUrl ?? "",
    userinfoUrl: provider.userinfoUrl ?? "",
    scopes: provider.scopes ?? "",
    usePkce: provider.usePkce ?? true,
    tokenAuthMethod: provider.tokenAuthMethod ?? "client_secret_post",
    claimIdField: provider.claimMapping?.idField ?? "",
    claimUsernameField: provider.claimMapping?.usernameField ?? "",
    claimDisplayNameField: provider.claimMapping?.displayNameField ?? "",
    claimEmailField: provider.claimMapping?.emailField ?? "",
    claimAvatarField: provider.claimMapping?.avatarField ?? "",
    allowSignUp: Boolean(provider.allowSignUp),
    defaultRole: provider.defaultRole ?? "member",
    icon: provider.icon ?? getOAuthPreset(provider.preset).icon,
    order: provider.order ?? 20,
  };
}

export function providerFromDraft(draft: ProviderDraft): AdminGenericOAuthProvider {
  const claimMapping: AdminGenericOAuthProvider["claimMapping"] = {};
  if (draft.claimIdField.trim()) claimMapping.idField = draft.claimIdField.trim();
  if (draft.claimUsernameField.trim()) claimMapping.usernameField = draft.claimUsernameField.trim();
  if (draft.claimDisplayNameField.trim()) {
    claimMapping.displayNameField = draft.claimDisplayNameField.trim();
  }
  if (draft.claimEmailField.trim()) claimMapping.emailField = draft.claimEmailField.trim();
  if (draft.claimAvatarField.trim()) claimMapping.avatarField = draft.claimAvatarField.trim();

  return {
    id: draft.id.trim().toLowerCase(),
    name: draft.name.trim(),
    preset: draft.preset,
    enabled: Boolean(draft.enabled),
    clientId: draft.clientId.trim(),
    clientSecret: draft.clearClientSecret ? "" : draft.clientSecret.trim(),
    hasClientSecret: draft.clearClientSecret
      ? false
      : Boolean(draft.hasClientSecret || draft.clientSecret.trim()),
    ...(draft.clearClientSecret ? { clearClientSecret: true } : {}),
    issuerUrl: draft.issuerUrl.trim(),
    authorizationUrl: draft.authorizationUrl.trim(),
    tokenUrl: draft.tokenUrl.trim(),
    userinfoUrl: draft.userinfoUrl.trim(),
    scopes: draft.scopes.trim() || getOAuthPreset(draft.preset).scopes,
    usePkce: Boolean(draft.usePkce),
    tokenAuthMethod: draft.tokenAuthMethod,
    claimMapping,
    allowSignUp: Boolean(draft.allowSignUp),
    defaultRole: draft.defaultRole,
    icon: draft.icon.trim().toLowerCase() || getOAuthPreset(draft.preset).icon,
    order: draft.order,
  };
}

export type OAuthOidcTranslator = (
  key: OAuthOidcTranslationKey,
  params?: Record<string, string | number>,
) => string;

export function validateProviderId(
  rawId: string,
  existingIds: ReadonlySet<string>,
  editingId: string | null,
  t: OAuthOidcTranslator,
): string | null {
  const normalizedId = rawId.trim().toLowerCase();
  if (isReservedProviderId(normalizedId)) {
    return t("oauthOidc.errReservedId", { id: normalizedId });
  }
  if (!PROVIDER_ID_PATTERN.test(normalizedId)) {
    return t("oauthOidc.errInvalidId");
  }
  if (normalizedId !== editingId && existingIds.has(normalizedId)) {
    return t("oauthOidc.errDuplicateId", { id: normalizedId });
  }
  return null;
}

export function validateProviderDraft(
  draft: ProviderDraft,
  existingIds: ReadonlySet<string>,
  editingId: string | null,
  t: OAuthOidcTranslator,
): string | null {
  const idError = validateProviderId(draft.id, existingIds, editingId, t);
  if (idError) {
    return idError;
  }
  if (!draft.name.trim()) {
    return t("oauthOidc.errNameRequired");
  }

  const urlChecks: Array<[string, string]> = [
    [draft.issuerUrl, t("oauthOidc.issuerUrlLabel")],
    [draft.authorizationUrl, t("oauthOidc.authorizationUrlLabel")],
    [draft.tokenUrl, t("oauthOidc.tokenUrlLabel")],
    [draft.userinfoUrl, t("oauthOidc.userinfoUrlLabel")],
  ];
  for (const [value, label] of urlChecks) {
    if (value.trim() && !isSafeHttpsUrl(value)) {
      return t("oauthOidc.errInvalidUrl", { field: label });
    }
  }

  if (!draft.issuerUrl.trim() && !(draft.authorizationUrl.trim() && draft.tokenUrl.trim())) {
    return t("oauthOidc.errEndpointsRequired");
  }
  return null;
}

export function cloneAdminProvider(p: AdminGenericOAuthProvider): AdminGenericOAuthProvider {
  return {
    ...p,
    claimMapping: { ...(p.claimMapping ?? {}) },
  };
}

export function applyPresetToDraft(
  draft: ProviderDraft,
  presetId: GenericOAuthPresetId,
  options: { isEditing: boolean; existingIds: ReadonlySet<string>; nextOrder: number },
): void {
  const preset = getOAuthPreset(presetId);
  draft.preset = preset.id;
  draft.issuerUrl = preset.issuerUrl;
  draft.authorizationUrl = preset.authorizationUrl;
  draft.tokenUrl = preset.tokenUrl;
  draft.userinfoUrl = preset.userinfoUrl;
  draft.scopes = preset.scopes;
  draft.usePkce = preset.usePkce;
  draft.tokenAuthMethod = preset.tokenAuthMethod;
  draft.icon = preset.icon;
  draft.claimIdField = preset.claimMapping.idField ?? "";
  draft.claimUsernameField = preset.claimMapping.usernameField ?? "";
  draft.claimDisplayNameField = preset.claimMapping.displayNameField ?? "";
  draft.claimEmailField = preset.claimMapping.emailField ?? "";
  draft.claimAvatarField = preset.claimMapping.avatarField ?? "";
  if (!options.isEditing) {
    draft.id = generateUniqueSlug(preset.defaultSlug, options.existingIds);
    draft.name = preset.name;
    draft.order = options.nextOrder;
  }
}
