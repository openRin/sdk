import { type AuthMethodRuntimeContext, defineServerPlugin } from "@openrin/plugin-kernel/server";
import { getOAuthPreset } from "./lib/presets.ts";
import {
  type AuthServiceWithResolver,
  type DynamicOAuthProviderDefinition,
  type DynamicOAuthProviderResolver,
  isProviderReady,
  type StoredGenericOAuthConfig,
  type StoredGenericOAuthProvider,
} from "./lib/types.ts";
import {
  clearOidcDiscoveryCache,
  discoverOidcEndpoints,
  type OidcDiscoveryDocument,
} from "./provider/discovery.ts";
import { GenericOAuthProvider } from "./provider/generic-oauth.ts";
import { invalidateOAuthOidcConfigCache, readCachedOAuthOidcConfig } from "./server/cache.ts";
import { oauthOidcSettingsSection } from "./server/settings.ts";

export {
  clearOidcDiscoveryCache,
  discoverOidcEndpoints,
  GenericOAuthProvider,
  invalidateOAuthOidcConfigCache,
  type OidcDiscoveryDocument,
  oauthOidcSettingsSection,
  type StoredGenericOAuthConfig,
  type StoredGenericOAuthProvider,
};

function toProviderDefinition(
  provider: StoredGenericOAuthProvider,
): DynamicOAuthProviderDefinition {
  const preset = getOAuthPreset(provider.preset);
  const kind = provider.issuerUrl.trim() ? "oidc" : preset.kind;
  return {
    id: provider.id,
    name: provider.name,
    kind,
    icon: provider.icon || preset.icon,
    order: provider.order,
    defaultRole: provider.defaultRole,
    allowSignUp: provider.allowSignUp,
    isEnabled: () => isProviderReady(provider),
    createProvider: () => (isProviderReady(provider) ? new GenericOAuthProvider(provider) : null),
  };
}

async function loadProviders(
  ctx: AuthMethodRuntimeContext,
): Promise<readonly StoredGenericOAuthProvider[]> {
  const db = ctx.db as unknown as D1Database;
  const envDb = (ctx.env as { DB?: unknown }).DB;
  const cacheKey = envDb !== null && typeof envDb === "object" ? envDb : db;
  const config = await readCachedOAuthOidcConfig(db, cacheKey);
  return config.providers;
}

export function createOAuthOidcResolver(): DynamicOAuthProviderResolver {
  return {
    id: "oauth-oidc",
    async listProviders(ctx) {
      const providers = await loadProviders(ctx);
      return providers.map(toProviderDefinition);
    },
    async getProvider(id, ctx) {
      const normalizedId = id.trim().toLowerCase();
      if (!normalizedId) return undefined;
      const providers = await loadProviders(ctx);
      const matched = providers.find((provider) => provider.id === normalizedId);
      return matched ? toProviderDefinition(matched) : undefined;
    },
  };
}

export const oauthOidcServerPlugin = defineServerPlugin({
  id: "oauth-oidc",
  name: "Generic OAuth2 / OIDC",
  description: "Multi-provider OAuth2 and OpenID Connect (OIDC) login plugin",
  defaultEnabled: true,
  inject: { required: ["auth"], optional: ["router"] },
  apply(ctx) {
    const auth = ctx.require("auth") as AuthServiceWithResolver;
    const resolver = createOAuthOidcResolver();
    if (typeof auth.registerOAuthProviderResolver === "function") {
      ctx.onDispose(auth.registerOAuthProviderResolver(resolver));
    }
    const router = typeof ctx.service === "function" ? ctx.service("router") : undefined;
    if (router) {
      ctx.onDispose(
        router.lazy("/v1/admin/oauth-oidc", () =>
          import("./server/routes.ts").then((m) => m.createAdminOAuthOidcRoutes()),
        ),
      );
    }
    ctx.on("admin:settings-sections", (sections) => [...sections, oauthOidcSettingsSection]);
  },
});

export default oauthOidcServerPlugin;
