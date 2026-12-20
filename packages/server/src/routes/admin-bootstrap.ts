import {
  type AdminBootstrapResponse,
  type AdminBootstrapSiteDTO,
  type AdminMenuItemConfig,
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type PublicSiteConfig,
  resolveEffectiveTimeZone,
  resolveLocalizedMetadata,
  type ThemeMetadata,
} from "@openrin/contracts";
import {
  fetchSiteContextFast,
  getRolePermissions,
  isMissingTableError,
  parseLockedModuleIds,
  parseSiteResult,
  resolveBundledModuleStates,
  SETTING_KEYS,
  SITE_SQL,
} from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import type { ServerPluginHost } from "../host/plugin-host.ts";
import type { RouterContext } from "../host/router.ts";
import { resolveRequestLocaleFromContext } from "../infra/errors.ts";
import { safeJsonParse } from "../infra/utils.ts";

function parseAdminMenuRows(results: unknown[] | undefined): AdminMenuItemConfig[] | null {
  const row = (results?.[0] as { value_json?: string } | undefined)?.value_json;
  if (!row) return null;
  const parsed = safeJsonParse<unknown>(row, null);
  return Array.isArray(parsed) ? (parsed as AdminMenuItemConfig[]) : null;
}

export function createAdminBootstrapHandler(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
  staticLockedIds: readonly string[] = [],
  host?: ServerPluginHost,
) {
  return async (c: RouterContext<ServerEnv>) => {
    c.header("Cache-Control", "private, no-store");

    const rawDb = c.get("rawDb");
    const user = c.get("user");
    const authService = host?.kernel.service("auth");
    const permissions = user
      ? [
          ...(authService
            ? authService.getRolePermissions(user.role)
            : getRolePermissions(user.role)),
        ]
      : [];
    const hasPanelAccess = Boolean(user && (user.role === "admin" || permissions.length > 0));
    const canManageSite = Boolean(
      hasPanelAccess && (user?.role === "admin" || permissions.includes("site:manage")),
    );

    let rawSite: PublicSiteConfig;
    let appliedMigrationNames: string[] = [];
    let adminMenu: AdminMenuItemConfig[] | null = null;
    if (canManageSite) {
      try {
        const [siteRes, migRes, menuRes] = await rawDb.batch([
          rawDb.prepare(SITE_SQL),
          rawDb.prepare("SELECT name FROM d1_migrations ORDER BY id ASC"),
          rawDb
            .prepare("SELECT value_json FROM site_settings WHERE key = ?")
            .bind(SETTING_KEYS.ADMIN_MENU),
        ]);
        rawSite = parseSiteResult(
          (siteRes?.results ?? []) as Array<{ key: string; value_json: string }>,
        );
        appliedMigrationNames = ((migRes?.results ?? []) as Array<{ name: string }>).map(
          (r) => r.name,
        );
        adminMenu = parseAdminMenuRows(menuRes?.results);
      } catch (err) {
        if (!isMissingTableError(err)) throw err;
        rawSite = await fetchSiteContextFast(rawDb);
        const msg = err instanceof Error ? err.message : String(err);
        if (!/d1_migrations/i.test(msg)) {
          try {
            const migRes = await rawDb
              .prepare("SELECT name FROM d1_migrations ORDER BY id ASC")
              .all<{ name: string }>();
            appliedMigrationNames = (migRes.results ?? []).map((r) => r.name);
          } catch (migErr) {
            if (!isMissingTableError(migErr)) throw migErr;
            appliedMigrationNames = [];
          }
        }
        try {
          const menuRes = await rawDb
            .prepare("SELECT value_json FROM site_settings WHERE key = ?")
            .bind(SETTING_KEYS.ADMIN_MENU)
            .all<{ value_json: string }>();
          adminMenu = parseAdminMenuRows(menuRes.results);
        } catch (menuErr) {
          if (!isMissingTableError(menuErr)) throw menuErr;
          adminMenu = null;
        }
      }
    } else if (hasPanelAccess) {
      try {
        const [siteRes, menuRes] = await rawDb.batch([
          rawDb.prepare(SITE_SQL),
          rawDb
            .prepare("SELECT value_json FROM site_settings WHERE key = ?")
            .bind(SETTING_KEYS.ADMIN_MENU),
        ]);
        rawSite = parseSiteResult(
          (siteRes?.results ?? []) as Array<{ key: string; value_json: string }>,
        );
        adminMenu = parseAdminMenuRows(menuRes?.results);
      } catch (err) {
        if (!isMissingTableError(err)) throw err;
        rawSite = await fetchSiteContextFast(rawDb);
        adminMenu = null;
      }
    } else {
      rawSite = await fetchSiteContextFast(rawDb);
    }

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
      ...(hasPanelAccess ? { adminMenu } : {}),
    };

    const payload: AdminBootstrapResponse = {
      initialized: rawSite.initialized,
      user: user ?? null,
      permissions,
      site,
    };

    if (hasPanelAccess) {
      payload.resourceManifests = host ? host.resources.getManifest() : [];

      const locale = resolveRequestLocaleFromContext(c);
      const moduleLabels: Record<string, string> = {};
      for (const manifest of moduleManifests) {
        moduleLabels[manifest.id] = resolveLocalizedMetadata(manifest, locale).name;
      }
      payload.moduleLabels = moduleLabels;

      if (canManageSite) {
        const { BUNDLED_MIGRATIONS } = await import("@openrin/db/migrations");
        const enabledMigrations = host
          ? await host.getEnabledMigrationsForStatesAsync(site.modules)
          : [];
        const appliedSet = new Set(appliedMigrationNames);
        const pendingNames = [...BUNDLED_MIGRATIONS, ...enabledMigrations]
          .filter((m) => !appliedSet.has(m.name))
          .map((m) => m.name);
        payload.pendingMigrations = {
          names: pendingNames,
          count: pendingNames.length,
        };
      }
    }

    return c.json(payload);
  };
}
