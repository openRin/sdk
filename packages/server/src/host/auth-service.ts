import type { Permission, Role } from "@openrin/contracts";
import {
  getRolePermissions,
  hasPermission,
  isRegisteredRole,
  listRoles,
  registerRole,
  registerRolePermissions,
} from "@openrin/core";
import type {
  AuthMethodDefinition,
  AuthMethodRuntimeContext,
  AuthService,
  OAuthProviderDefinition,
  OAuthProviderResolver,
} from "@openrin/plugin-kernel/server";

function sortOAuthProviders(
  providers: Iterable<OAuthProviderDefinition>,
): OAuthProviderDefinition[] {
  return [...providers].sort(
    (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
  );
}

export function createHostAuthService(): AuthService {
  const methods = new Map<string, AuthMethodDefinition>();
  const oauthProviders = new Map<string, OAuthProviderDefinition>();
  const oauthResolvers = new Map<string, OAuthProviderResolver>();

  const registerMethod = (def: AuthMethodDefinition) => {
    methods.set(def.id, def);
    return () => {
      if (methods.get(def.id) === def) {
        methods.delete(def.id);
      }
    };
  };

  return {
    hasPermission: (role: Role, permission: Permission, options?: { isOwner?: boolean }) =>
      hasPermission(role, permission, options),
    registerMethod,
    listMethods: () =>
      [...methods.values()].sort(
        (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
      ),
    registerOAuthProvider(def: OAuthProviderDefinition) {
      oauthProviders.set(def.id, def);
      const encodedId = encodeURIComponent(def.id);
      const disposeMethod = registerMethod({
        id: def.id,
        kind: def.kind ?? "oauth",
        label: def.name,
        ...(def.i18n ? { i18n: def.i18n } : {}),
        ...(def.icon ? { icon: def.icon } : {}),
        order: def.order ?? 100,
        startUrl: `/api/v1/auth/oauth/${encodedId}`,
        linkUrl: `/api/v1/auth/oauth/${encodedId}?intent=link`,
        supportsLink: true,
        isEnabled: def.isEnabled,
      });
      return () => {
        if (oauthProviders.get(def.id) === def) {
          oauthProviders.delete(def.id);
        }
        disposeMethod();
      };
    },
    getOAuthProvider: (id: string) => oauthProviders.get(id),
    listOAuthProviders: () => sortOAuthProviders(oauthProviders.values()),
    registerOAuthProviderResolver(resolver: OAuthProviderResolver) {
      oauthResolvers.set(resolver.id, resolver);
      return () => {
        if (oauthResolvers.get(resolver.id) === resolver) {
          oauthResolvers.delete(resolver.id);
        }
      };
    },
    async resolveOAuthProviders(ctx: AuthMethodRuntimeContext) {
      if (oauthResolvers.size === 0) {
        return sortOAuthProviders(oauthProviders.values());
      }
      const merged = new Map<string, OAuthProviderDefinition>(oauthProviders);
      const dynamicBatches = await Promise.all(
        [...oauthResolvers.values()].map((resolver) => resolver.listProviders(ctx)),
      );
      for (const batch of dynamicBatches) {
        for (const def of batch) {
          if (!merged.has(def.id)) {
            merged.set(def.id, def);
          }
        }
      }
      return sortOAuthProviders(merged.values());
    },
    async resolveOAuthProvider(id: string, ctx: AuthMethodRuntimeContext) {
      const staticDef = oauthProviders.get(id);
      if (staticDef) {
        return staticDef;
      }
      for (const resolver of oauthResolvers.values()) {
        const dynamicDef = await resolver.getProvider(id, ctx);
        if (dynamicDef) {
          return dynamicDef;
        }
      }
      return undefined;
    },
    registerRole: (def) => registerRole(def),
    registerRolePermissions: (grants) => registerRolePermissions(grants),
    listRoles: () => listRoles(),
    isRegisteredRole: (role: string) => isRegisteredRole(role),
    getRolePermissions: (role: Role) => getRolePermissions(role),
  };
}
