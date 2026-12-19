import type {
  GenericOAuthPresetId,
  OAuthClaimMapping,
  ProviderDefaultRole,
  TokenAuthMethod,
} from "./types.ts";

export interface OAuthPresetDefinition {
  readonly id: GenericOAuthPresetId;
  readonly name: string;
  readonly kind: "oauth" | "oidc";
  readonly defaultSlug: string;
  readonly icon: string;
  readonly issuerUrl: string;
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly userinfoUrl: string;
  readonly scopes: string;
  readonly usePkce: boolean;
  readonly tokenAuthMethod: TokenAuthMethod;
  readonly claimMapping: OAuthClaimMapping;
  readonly requiresDiscovery: boolean;
}

export const OAUTH_PRESETS: Readonly<Record<GenericOAuthPresetId, OAuthPresetDefinition>> = {
  github: {
    id: "github",
    name: "GitHub",
    kind: "oauth",
    defaultSlug: "github",
    icon: "github",
    issuerUrl: "",
    authorizationUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    userinfoUrl: "https://api.github.com/user",
    scopes: "read:user user:email",
    usePkce: false,
    tokenAuthMethod: "client_secret_post",
    claimMapping: {
      idField: "id",
      usernameField: "login",
      displayNameField: "name",
      emailField: "email",
      avatarField: "avatar_url",
    },
    requiresDiscovery: false,
  },
  google: {
    id: "google",
    name: "Google",
    kind: "oidc",
    defaultSlug: "google",
    icon: "google",
    issuerUrl: "https://accounts.google.com",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    scopes: "openid email profile",
    usePkce: true,
    tokenAuthMethod: "client_secret_post",
    claimMapping: {},
    requiresDiscovery: false,
  },
  microsoft: {
    id: "microsoft",
    name: "Microsoft",
    kind: "oidc",
    defaultSlug: "microsoft",
    icon: "microsoft",
    issuerUrl: "https://login.microsoftonline.com/common/v2.0",
    authorizationUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    userinfoUrl: "https://graph.microsoft.com/oidc/userinfo",
    scopes: "openid email profile",
    usePkce: true,
    tokenAuthMethod: "client_secret_post",
    claimMapping: {},
    requiresDiscovery: false,
  },
  discord: {
    id: "discord",
    name: "Discord",
    kind: "oauth",
    defaultSlug: "discord",
    icon: "discord",
    issuerUrl: "",
    authorizationUrl: "https://discord.com/oauth2/authorize",
    tokenUrl: "https://discord.com/api/oauth2/token",
    userinfoUrl: "https://discord.com/api/users/@me",
    scopes: "identify email",
    usePkce: true,
    tokenAuthMethod: "client_secret_post",
    claimMapping: {
      idField: "id",
      usernameField: "username",
      displayNameField: "global_name",
      emailField: "email",
      avatarField: "avatar",
    },
    requiresDiscovery: false,
  },
  gitlab: {
    id: "gitlab",
    name: "GitLab",
    kind: "oidc",
    defaultSlug: "gitlab",
    icon: "gitlab",
    issuerUrl: "https://gitlab.com",
    authorizationUrl: "https://gitlab.com/oauth/authorize",
    tokenUrl: "https://gitlab.com/oauth/token",
    userinfoUrl: "https://gitlab.com/oauth/userinfo",
    scopes: "openid email profile",
    usePkce: true,
    tokenAuthMethod: "client_secret_post",
    claimMapping: {},
    requiresDiscovery: false,
  },
  oidc: {
    id: "oidc",
    name: "OpenID Connect",
    kind: "oidc",
    defaultSlug: "oidc",
    icon: "oidc",
    issuerUrl: "",
    authorizationUrl: "",
    tokenUrl: "",
    userinfoUrl: "",
    scopes: "openid email profile",
    usePkce: true,
    tokenAuthMethod: "client_secret_post",
    claimMapping: {},
    requiresDiscovery: true,
  },
  custom: {
    id: "custom",
    name: "Custom OAuth2",
    kind: "oauth",
    defaultSlug: "custom-oauth",
    icon: "key",
    issuerUrl: "",
    authorizationUrl: "",
    tokenUrl: "",
    userinfoUrl: "",
    scopes: "openid email profile",
    usePkce: true,
    tokenAuthMethod: "client_secret_post",
    claimMapping: {},
    requiresDiscovery: false,
  },
};

export const OAUTH_PRESET_LIST: readonly OAuthPresetDefinition[] = [
  OAUTH_PRESETS.github,
  OAUTH_PRESETS.google,
  OAUTH_PRESETS.microsoft,
  OAUTH_PRESETS.discord,
  OAUTH_PRESETS.gitlab,
  OAUTH_PRESETS.oidc,
  OAUTH_PRESETS.custom,
];

export const PROVIDER_ICON_OPTIONS = [
  "github",
  "google",
  "microsoft",
  "discord",
  "gitlab",
  "oidc",
  "shield",
  "key",
  "globe",
  "lock",
  "link",
] as const;

export const PROVIDER_ROLE_OPTIONS: readonly ProviderDefaultRole[] = [
  "member",
  "author",
  "editor",
  "admin",
];

export function isGenericOAuthPresetId(value: unknown): value is GenericOAuthPresetId {
  return typeof value === "string" && Object.hasOwn(OAUTH_PRESETS, value);
}

export function getOAuthPreset(preset: unknown): OAuthPresetDefinition {
  return isGenericOAuthPresetId(preset) ? OAUTH_PRESETS[preset] : OAUTH_PRESETS.custom;
}
