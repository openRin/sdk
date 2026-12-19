import { getOAuthPreset } from "./presets.ts";
import type { StoredGenericOAuthConfig } from "./types.ts";

export interface LegacyGitHubOAuthConfig {
  enabled?: boolean;
  clientId?: string;
  clientSecret?: string;
}

export function migrateLegacyGitHubConfig(rawLegacy: unknown): StoredGenericOAuthConfig | null {
  if (!rawLegacy || typeof rawLegacy !== "object" || Array.isArray(rawLegacy)) {
    return null;
  }
  const legacy = rawLegacy as LegacyGitHubOAuthConfig;
  const clientId = typeof legacy.clientId === "string" ? legacy.clientId.trim() : "";
  const clientSecret = typeof legacy.clientSecret === "string" ? legacy.clientSecret.trim() : "";
  if (!clientId) {
    return null;
  }

  const preset = getOAuthPreset("github");
  return {
    providers: [
      {
        id: "github",
        name: preset.name,
        preset: "github",
        enabled: Boolean(legacy.enabled),
        clientId,
        clientSecret,
        issuerUrl: preset.issuerUrl,
        authorizationUrl: preset.authorizationUrl,
        tokenUrl: preset.tokenUrl,
        userinfoUrl: preset.userinfoUrl,
        scopes: preset.scopes,
        usePkce: preset.usePkce,
        tokenAuthMethod: preset.tokenAuthMethod,
        claimMapping: { ...preset.claimMapping },
        allowSignUp: false,
        defaultRole: "member",
        icon: preset.icon,
        order: 10,
      },
    ],
  };
}
