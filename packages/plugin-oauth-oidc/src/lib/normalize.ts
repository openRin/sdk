import { getOAuthPreset, isGenericOAuthPresetId, PROVIDER_ROLE_OPTIONS } from "./presets.ts";
import {
  type AdminGenericOAuthProvider,
  isReservedProviderId,
  isSafeClaimPath,
  MAX_PROVIDERS,
  type OAuthClaimMapping,
  PROVIDER_ID_PATTERN,
  type ProviderDefaultRole,
  type StoredGenericOAuthConfig,
  type StoredGenericOAuthProvider,
  type TokenAuthMethod,
} from "./types.ts";
import { assertSafeHttpsUrl } from "./url-safety.ts";

export const DEFAULT_OAUTH_OIDC_CONFIG: StoredGenericOAuthConfig = {
  providers: [],
};

const VALID_ROLES = new Set<string>(PROVIDER_ROLE_OPTIONS);

function trimField(value: unknown, maxLength = 512): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function normalizeClaimMapping(raw: unknown): OAuthClaimMapping {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const out: OAuthClaimMapping = {};
  const idField = trimField(obj.idField, 128);
  const usernameField = trimField(obj.usernameField, 128);
  const displayNameField = trimField(obj.displayNameField, 128);
  const emailField = trimField(obj.emailField, 128);
  const avatarField = trimField(obj.avatarField, 128);
  if (idField && isSafeClaimPath(idField)) out.idField = idField;
  if (usernameField && isSafeClaimPath(usernameField)) out.usernameField = usernameField;
  if (displayNameField && isSafeClaimPath(displayNameField))
    out.displayNameField = displayNameField;
  if (emailField && isSafeClaimPath(emailField)) out.emailField = emailField;
  if (avatarField && isSafeClaimPath(avatarField)) out.avatarField = avatarField;
  return out;
}

function normalizeTokenAuthMethod(raw: unknown, fallback: TokenAuthMethod): TokenAuthMethod {
  return raw === "client_secret_basic" || raw === "client_secret_post" ? raw : fallback;
}

function normalizeRole(raw: unknown): ProviderDefaultRole {
  return typeof raw === "string" && VALID_ROLES.has(raw) ? (raw as ProviderDefaultRole) : "member";
}

function normalizeOrder(raw: unknown, index: number): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (Number.isFinite(num)) {
    return Math.max(0, Math.min(9999, Math.round(num)));
  }
  return 20 + index * 10;
}

export function normalizeStoredProvider(
  raw: unknown,
  index: number,
): StoredGenericOAuthProvider | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const id = trimField(obj.id, 64).toLowerCase();
  if (!PROVIDER_ID_PATTERN.test(id) || isReservedProviderId(id)) {
    return null;
  }

  const presetId = isGenericOAuthPresetId(obj.preset) ? obj.preset : "custom";
  const preset = getOAuthPreset(presetId);

  return {
    id,
    name: trimField(obj.name, 80) || preset.name,
    preset: presetId,
    enabled: Boolean(obj.enabled),
    clientId: trimField(obj.clientId, 256),
    clientSecret: trimField(obj.clientSecret, 512),
    issuerUrl: trimField(obj.issuerUrl, 512),
    authorizationUrl: trimField(obj.authorizationUrl, 512),
    tokenUrl: trimField(obj.tokenUrl, 512),
    userinfoUrl: trimField(obj.userinfoUrl, 512),
    scopes: trimField(obj.scopes, 512) || preset.scopes,
    usePkce: obj.usePkce === undefined ? preset.usePkce : Boolean(obj.usePkce),
    tokenAuthMethod: normalizeTokenAuthMethod(obj.tokenAuthMethod, preset.tokenAuthMethod),
    claimMapping: normalizeClaimMapping(obj.claimMapping),
    allowSignUp: Boolean(obj.allowSignUp),
    defaultRole: normalizeRole(obj.defaultRole),
    icon: trimField(obj.icon, 40).toLowerCase() || preset.icon,
    order: normalizeOrder(obj.order, index),
  };
}

export function normalizeStoredConfig(raw: unknown): StoredGenericOAuthConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { providers: [] };
  }
  const list = (raw as { providers?: unknown }).providers;
  if (!Array.isArray(list)) {
    return { providers: [] };
  }
  const seen = new Set<string>();
  const providers: StoredGenericOAuthProvider[] = [];
  for (let i = 0; i < list.length && providers.length < MAX_PROVIDERS; i++) {
    const normalized = normalizeStoredProvider(list[i], i);
    if (!normalized || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    providers.push(normalized);
  }
  return { providers };
}

export function toAdminProvider(provider: StoredGenericOAuthProvider): AdminGenericOAuthProvider {
  return {
    ...provider,
    claimMapping: { ...provider.claimMapping },
    clientSecret: "",
    hasClientSecret: Boolean(provider.clientSecret.trim()),
  };
}

function validateOptionalHttpsUrl(raw: string, fieldLabel: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return assertSafeHttpsUrl(trimmed, fieldLabel);
}

export function normalizeAndMergeProvidersInput(
  rawProviders: unknown,
  existingProviders: readonly StoredGenericOAuthProvider[],
): StoredGenericOAuthProvider[] {
  if (!Array.isArray(rawProviders)) {
    throw new Error("providers must be an array");
  }
  if (rawProviders.length > MAX_PROVIDERS) {
    throw new Error(`At most ${MAX_PROVIDERS} OAuth providers can be configured`);
  }

  const prevById = new Map(existingProviders.map((provider) => [provider.id, provider]));
  const seen = new Set<string>();
  const next: StoredGenericOAuthProvider[] = [];

  for (let i = 0; i < rawProviders.length; i++) {
    const item = rawProviders[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Invalid OAuth provider entry at index ${i}`);
    }
    const obj = item as Record<string, unknown>;
    const id = trimField(obj.id, 64).toLowerCase();
    if (!PROVIDER_ID_PATTERN.test(id)) {
      throw new Error(`Invalid provider ID "${id}": must match /^[a-z0-9][a-z0-9-]{1,31}$/`);
    }
    if (isReservedProviderId(id)) {
      throw new Error(`Provider ID "${id}" is reserved and cannot be used`);
    }
    if (seen.has(id)) {
      throw new Error(`Duplicate provider ID "${id}"`);
    }
    seen.add(id);

    const presetId = isGenericOAuthPresetId(obj.preset) ? obj.preset : "custom";
    const preset = getOAuthPreset(presetId);
    const name = trimField(obj.name, 80);
    if (!name) {
      throw new Error(`Provider "${id}" must have a display name`);
    }

    const issuerUrl = validateOptionalHttpsUrl(
      trimField(obj.issuerUrl, 512),
      `Provider "${id}" Issuer URL`,
    );
    const authorizationUrl = validateOptionalHttpsUrl(
      trimField(obj.authorizationUrl, 512),
      `Provider "${id}" Authorization URL`,
    );
    const tokenUrl = validateOptionalHttpsUrl(
      trimField(obj.tokenUrl, 512),
      `Provider "${id}" Token URL`,
    );
    const userinfoUrl = validateOptionalHttpsUrl(
      trimField(obj.userinfoUrl, 512),
      `Provider "${id}" Userinfo URL`,
    );

    const enabled = Boolean(obj.enabled);
    if (enabled && !issuerUrl && !(authorizationUrl && tokenUrl)) {
      throw new Error(
        `Enabled provider "${id}" requires an Issuer URL or both Authorization URL and Token URL`,
      );
    }

    const incomingSecret = trimField(obj.clientSecret, 512);
    const clearSecret = obj.clearClientSecret === true;
    const prevSecret = prevById.get(id)?.clientSecret ?? "";
    const clientSecret = clearSecret ? "" : incomingSecret || prevSecret;

    next.push({
      id,
      name,
      preset: presetId,
      enabled,
      clientId: trimField(obj.clientId, 256),
      clientSecret,
      issuerUrl,
      authorizationUrl,
      tokenUrl,
      userinfoUrl,
      scopes: trimField(obj.scopes, 512) || preset.scopes,
      usePkce: obj.usePkce === undefined ? preset.usePkce : Boolean(obj.usePkce),
      tokenAuthMethod: normalizeTokenAuthMethod(obj.tokenAuthMethod, preset.tokenAuthMethod),
      claimMapping: normalizeClaimMapping(obj.claimMapping),
      allowSignUp: Boolean(obj.allowSignUp),
      defaultRole: normalizeRole(obj.defaultRole),
      icon: trimField(obj.icon, 40).toLowerCase() || preset.icon,
      order: normalizeOrder(obj.order, i),
    });
  }

  return next;
}
