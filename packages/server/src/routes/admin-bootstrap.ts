import {
  type AdminBootstrapResponse,
  type AdminBootstrapSiteDTO,
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  resolveEffectiveTimeZone,
  resolveLocalizedMetadata,
  type ThemeMetadata,
} from "@openrin/contracts";
import {
  fetchSiteContextFast,
  getRolePermissions,
  parseLockedModuleIds,
  resolveBundledModuleStates,
} from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import type { ServerPluginHost } from "../host/plugin-host.ts";
import type { RouterContext } from "../host/router.ts";
import { resolveRequestLocaleFromContext } from "../infra/errors.ts";

export function createAdminBootstrapHandler(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
  staticLockedIds: readonly string[] = [],
  host?: ServerPluginHost,
) {
  return async (c: RouterContext<ServerEnv>) => {
    c.header("Cache-Control", "private, no-store");

    const rawDb = c.get("rawDb");
    const rawSite = await fetchSiteContextFast(rawDb);
    const lockedIds = parseLockedModuleIds(
      c.env.RIN_FORCE_PLUGINS,
      moduleManifests,
      staticLockedIds,
    );
    const effectiveThemeId =
      themes.find((t) => t.id === rawSite.activeThemeId)?.id ??
      themes[0]?.id ??
      (rawSite.activeThemeId || null);
    const hasFaviconVariants =
      rawSite.siteFaviconVariants && Object.keys(rawSite.siteFaviconVariants).length > 0;
    const site: AdminBootstrapSiteDTO = {
      siteName: rawSite.siteName,
      siteFavicon: rawSite.siteFavicon ?? "",
      ...(hasFaviconVariants ? { siteFaviconVariants: rawSite.siteFaviconVariants } : {}),
      modules: resolveBundledModuleStates(rawSite.modules, moduleManifests, lockedIds),
      cacheEpoch: rawSite.cacheEpoch,
      activeThemeId: effectiveThemeId,
      timezone: resolveEffectiveTimeZone(rawSite.i18n.timezone, rawSite.i18n.defaultLocale),
    };

    const user = c.get("user");
    const authService = host?.kernel.service("auth");
    const permissions = user
      ? [
          ...(authService
            ? authService.getRolePermissions(user.role)
            : getRolePermissions(user.role)),
        ]
      : [];

    const payload: AdminBootstrapResponse = {
      initialized: rawSite.initialized,
      user: user ?? null,
      permissions,
      site,
    };

    const hasPanelAccess = Boolean(user && (user.role === "admin" || permissions.length > 0));
    if (hasPanelAccess) {
      payload.resourceManifests = host ? host.resources.getManifest() : [];

      const locale = resolveRequestLocaleFromContext(c);
      const moduleLabels: Record<string, string> = {};
      for (const manifest of moduleManifests) {
        moduleLabels[manifest.id] = resolveLocalizedMetadata(manifest, locale).name;
      }
      payload.moduleLabels = moduleLabels;

      const canManageSite = user?.role === "admin" || permissions.includes("site:manage");
      if (canManageSite) {
        const { getMigrationStatus } = await import("@openrin/db/migrations");
        const enabledMigrations = host ? await host.getEnabledMigrations(c.env, rawDb) : [];
        const status = await getMigrationStatus(rawDb, enabledMigrations);
        payload.pendingMigrations = {
          names: status.pending,
          count: status.pending.length,
        };
      }
    }

    return c.json(payload);
  };
}
