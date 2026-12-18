import type {
  AuthMethodKind,
  LocalizedMetaMap,
  Permission,
  RinD1Database,
  Role,
  RoleDTO,
} from "@openrin/contracts";
import type { Disposer } from "../types.ts";

export interface OAuthProfile {
  readonly providerUserId: string;
  readonly username: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly avatarUrl: string | null;
  readonly accessToken: string;
}

export interface OAuthPkceChallenge {
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
}

export interface OAuthTokenExchangeOptions {
  readonly codeVerifier?: string;
}

export interface OAuthProvider {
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

export interface AuthMethodRuntimeContext {
  readonly db: RinD1Database;
  readonly env: Record<string, unknown>;
}

export interface AuthMethodDefinition {
  readonly id: string;
  readonly kind: AuthMethodKind;
  readonly label: string;
  readonly i18n?: LocalizedMetaMap;
  readonly icon?: string;
  readonly order?: number;
  readonly startUrl?: string;
  readonly linkUrl?: string;
  readonly supportsLink?: boolean;
  readonly isEnabled?: (ctx: AuthMethodRuntimeContext) => boolean | Promise<boolean>;
}

export interface OAuthProviderDefinition {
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
  ) => OAuthProvider | null | Promise<OAuthProvider | null>;
}

export interface RoleRegistration {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly i18n?: LocalizedMetaMap;
  readonly permissions: readonly Permission[];
  readonly inherits?: Role;
  readonly order?: number;
}

export interface OAuthProviderResolver {
  readonly id: string;
  listProviders(
    ctx: AuthMethodRuntimeContext,
  ): Promise<readonly OAuthProviderDefinition[]> | readonly OAuthProviderDefinition[];
  getProvider(
    id: string,
    ctx: AuthMethodRuntimeContext,
  ): Promise<OAuthProviderDefinition | undefined> | OAuthProviderDefinition | undefined;
}

export interface AuthService {
  hasPermission(role: Role, permission: Permission, options?: { isOwner?: boolean }): boolean;
  registerMethod(def: AuthMethodDefinition): Disposer;
  listMethods(): readonly AuthMethodDefinition[];
  registerOAuthProvider(def: OAuthProviderDefinition): Disposer;
  getOAuthProvider(id: string): OAuthProviderDefinition | undefined;
  listOAuthProviders(): readonly OAuthProviderDefinition[];
  registerOAuthProviderResolver(resolver: OAuthProviderResolver): Disposer;
  resolveOAuthProviders(ctx: AuthMethodRuntimeContext): Promise<readonly OAuthProviderDefinition[]>;
  resolveOAuthProvider(
    id: string,
    ctx: AuthMethodRuntimeContext,
  ): Promise<OAuthProviderDefinition | undefined>;
  registerRole(def: RoleRegistration): Disposer;
  registerRolePermissions(grants: Partial<Record<Role, readonly Permission[]>>): Disposer;
  listRoles(): readonly RoleDTO[];
  isRegisteredRole(role: string): boolean;
  getRolePermissions(role: Role): readonly Permission[];
}
