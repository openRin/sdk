import type { LocalizedMetaMap, Role } from "@openrin/contracts";
import type {
  AuthMethodRuntimeContext,
  AuthService,
  OAuthProfile,
} from "@openrin/plugin-kernel/server";

export const OAUTH_OIDC_SETTING_KEY = "oauth.oidc.providers";
export const OAUTH_OIDC_SECTION_ID = "oauthOidc";
export const MAX_PROVIDERS = 32;

export const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;

export const RESERVED_PROVIDER_IDS = new Set([
  "password",
  "providers",
  "methods",
  "login",
  "logout",
  "callback",
  "setup",
  "register",
  "session",
  "local",
  "passkey",
]);

export type GenericOAuthPresetId =
  "github" | "google" | "microsoft" | "discord" | "gitlab" | "oidc" | "custom";

export type TokenAuthMethod = "client_secret_post" | "client_secret_basic";

export type ProviderDefaultRole = "member" | "author" | "editor" | "admin";

export interface OAuthClaimMapping {
  idField?: string;
  usernameField?: string;
  displayNameField?: string;
  emailField?: string;
  avatarField?: string;
}

export interface StoredGenericOAuthProvider {
  id: string;
  name: string;
  preset: GenericOAuthPresetId;
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  issuerUrl: string;
  authorizationUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  scopes: string;
  usePkce: boolean;
  tokenAuthMethod: TokenAuthMethod;
  claimMapping: OAuthClaimMapping;
  allowSignUp: boolean;
  defaultRole: ProviderDefaultRole;
  icon: string;
  order: number;
}

export interface StoredGenericOAuthConfig {
  providers: StoredGenericOAuthProvider[];
}

export interface AdminGenericOAuthProvider extends StoredGenericOAuthProvider {
  hasClientSecret: boolean;
  clearClientSecret?: boolean;
}

export interface AdminGenericOAuthSectionState extends Record<string, unknown> {
  providers: AdminGenericOAuthProvider[];
}

export interface OAuthPkceChallenge {
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
}

export interface OAuthTokenExchangeOptions {
  readonly codeVerifier?: string;
}

export interface DynamicOAuthProvider {
  readonly id: string;
  readonly usePkce?: boolean;
  getAuthorizationUrl(
    redirectUri: string,
    state: string,
    pkce?: OAuthPkceChallenge,
  ): string | Promise<string>;
  exchangeCodeForProfile(
    code: string,
    redirectUri: string,
    options?: OAuthTokenExchangeOptions,
  ): Promise<OAuthProfile>;
}

export interface DynamicOAuthProviderDefinition {
  readonly id: string;
  readonly name: string;
  readonly kind?: "oauth" | "oidc";
  readonly i18n?: LocalizedMetaMap;
  readonly icon?: string;
  readonly order?: number;
  readonly defaultRole?: Role;
  readonly allowSignUp?: boolean;
  readonly isEnabled: (ctx: AuthMethodRuntimeContext) => boolean | Promise<boolean>;
  readonly createProvider: (
    ctx: AuthMethodRuntimeContext,
  ) => DynamicOAuthProvider | null | Promise<DynamicOAuthProvider | null>;
}

export interface DynamicOAuthProviderResolver {
  readonly id: string;
  listProviders(
    ctx: AuthMethodRuntimeContext,
  ): Promise<readonly DynamicOAuthProviderDefinition[]> | readonly DynamicOAuthProviderDefinition[];
  getProvider(
    id: string,
    ctx: AuthMethodRuntimeContext,
  ):
    | Promise<DynamicOAuthProviderDefinition | undefined>
    | DynamicOAuthProviderDefinition
    | undefined;
}

export type AuthServiceWithResolver = AuthService & {
  registerOAuthProviderResolver?: (resolver: DynamicOAuthProviderResolver) => () => void;
};

export const FORBIDDEN_CLAIM_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export function isSafeClaimPath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed || FORBIDDEN_CLAIM_SEGMENTS.has(trimmed)) {
    return false;
  }
  for (const segment of trimmed.split(".")) {
    if (!segment || FORBIDDEN_CLAIM_SEGMENTS.has(segment)) {
      return false;
    }
  }
  return true;
}

export function isReservedProviderId(id: string): boolean {
  return RESERVED_PROVIDER_IDS.has(id.trim().toLowerCase());
}

export function isValidProviderId(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  return PROVIDER_ID_PATTERN.test(normalized) && !RESERVED_PROVIDER_IDS.has(normalized);
}

export function allowsPublicPkceClient(
  provider: Pick<StoredGenericOAuthProvider, "usePkce" | "preset">,
): boolean {
  return Boolean(provider.usePkce && (provider.preset === "oidc" || provider.preset === "custom"));
}

export function isProviderReady(provider: StoredGenericOAuthProvider): boolean {
  if (!provider.enabled || !provider.clientId.trim()) {
    return false;
  }
  const hasEndpoints =
    Boolean(provider.issuerUrl.trim()) ||
    Boolean(provider.authorizationUrl.trim() && provider.tokenUrl.trim());
  if (!hasEndpoints) {
    return false;
  }
  return Boolean(provider.clientSecret.trim() || allowsPublicPkceClient(provider));
}
