import {
  type AdminBootstrapMigrationsDTO,
  type AdminBootstrapResponse,
  type AdminBootstrapSiteDTO,
  resolveEffectiveTimeZone,
} from "@openrin/contracts";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
import {
  adminBootstrapState,
  patchAdminBootstrapSite,
  resetAdminBootstrapState,
} from "./bootstrap-state.ts";
import { setCache } from "./cache.ts";
import { coreApi } from "./core-api.ts";
import { syncDocumentFavicon } from "./favicon.ts";
import { ApiClientError, apiRequest } from "./http.ts";
import { moduleStates, setModuleStates } from "./modules.ts";
import { sessionState } from "./session.ts";
import { migrationState } from "./system-notices.ts";

let bootstrapInFlight: Promise<AdminBootstrapResponse> | null = null;

function buildCurrentSnapshot(): AdminBootstrapResponse {
  const peekedSite = coreApi.peekSiteBootstrap()?.site;
  const peekedFaviconVariants = peekedSite?.siteFaviconVariants;
  const hasPeekedVariants = peekedFaviconVariants && Object.keys(peekedFaviconVariants).length > 0;
  const site: AdminBootstrapSiteDTO = adminBootstrapState.site ?? {
    siteName: peekedSite?.siteName ?? "Rin",
    siteFavicon: peekedSite?.siteFavicon ?? "",
    ...(hasPeekedVariants ? { siteFaviconVariants: { ...peekedFaviconVariants } } : {}),
    modules: { ...moduleStates.value },
    cacheEpoch: peekedSite?.cacheEpoch ?? 1,
    activeThemeId: peekedSite?.activeThemeId ?? null,
    ...(peekedSite?.i18n
      ? {
          timezone: resolveEffectiveTimeZone(
            peekedSite.i18n.timezone,
            peekedSite.i18n.defaultLocale,
          ),
        }
      : {}),
  };
  const snapshot: AdminBootstrapResponse = {
    initialized: Boolean(sessionState.initialized),
    user: sessionState.user,
    permissions: [...sessionState.permissions],
    site,
  };
  if (adminBootstrapState.resourceManifests !== null) {
    snapshot.resourceManifests = adminBootstrapState.resourceManifests;
  }
  if (Object.keys(adminBootstrapState.moduleLabels).length > 0) {
    snapshot.moduleLabels = { ...adminBootstrapState.moduleLabels };
  }
  if (adminBootstrapState.hasPendingMigrations && adminBootstrapState.pendingMigrations) {
    snapshot.pendingMigrations = adminBootstrapState.pendingMigrations;
  }
  return snapshot;
}

async function applyBootstrapResponse(
  res: AdminBootstrapResponse,
): Promise<AdminBootstrapResponse> {
  sessionState.initialized = res.initialized;
  sessionState.user = res.user;
  sessionState.permissions = res.permissions ?? [];
  sessionState.userChecked = true;

  adminBootstrapState.site = res.site;
  await setModuleStates(res.site.modules).catch(() => {});
  syncDocumentFavicon(res.site.siteFavicon, false, res.site.siteFaviconVariants);

  if (Array.isArray(res.resourceManifests)) {
    const manifests = res.resourceManifests as ResourceUiManifest[];
    adminBootstrapState.resourceManifests = manifests;
    setCache("/api/v1/admin/resources/manifest", { resources: manifests });
  } else {
    adminBootstrapState.resourceManifests = null;
  }

  adminBootstrapState.moduleLabels = res.moduleLabels ? { ...res.moduleLabels } : {};

  if (res.pendingMigrations) {
    const normalized: AdminBootstrapMigrationsDTO = {
      names: [...res.pendingMigrations.names],
      count: res.pendingMigrations.count,
    };
    adminBootstrapState.pendingMigrations = normalized;
    adminBootstrapState.hasPendingMigrations = true;
    migrationState.pending = normalized.names;
    migrationState.checked = true;
  } else {
    adminBootstrapState.pendingMigrations = null;
    adminBootstrapState.hasPendingMigrations = false;
    migrationState.pending = [];
    migrationState.checked = false;
  }

  adminBootstrapState.loaded = true;
  return res;
}

function isBootstrapUnsupportedError(err: unknown): boolean {
  return (
    err instanceof ApiClientError &&
    (err.status === 404 || err.status === 405 || err.status === 501)
  );
}

async function loadLegacyBootstrapFallback(): Promise<AdminBootstrapResponse> {
  const [setupStatus, meRes, siteRes] = await Promise.all([
    coreApi.getSetupStatus(),
    coreApi.getMe().catch(() => null),
    coreApi.getSiteBootstrap().catch(() => null),
  ]);

  const user = meRes?.user ?? null;
  const permissions = meRes?.permissions ? [...meRes.permissions] : [];
  const fallbackVariants = siteRes?.site?.siteFaviconVariants;
  const hasFallbackVariants = fallbackVariants && Object.keys(fallbackVariants).length > 0;
  const site: AdminBootstrapSiteDTO = {
    siteName: siteRes?.site?.siteName ?? "Rin",
    siteFavicon: siteRes?.site?.siteFavicon ?? "",
    ...(hasFallbackVariants ? { siteFaviconVariants: { ...fallbackVariants } } : {}),
    modules: siteRes?.site?.modules ?? { ...moduleStates.value },
    cacheEpoch: siteRes?.site?.cacheEpoch ?? 1,
    activeThemeId: siteRes?.site?.activeThemeId || null,
    ...(siteRes?.site?.i18n
      ? {
          timezone: resolveEffectiveTimeZone(
            siteRes.site.i18n.timezone,
            siteRes.site.i18n.defaultLocale,
          ),
        }
      : {}),
  };

  const fallback: AdminBootstrapResponse = {
    initialized: setupStatus.initialized,
    user,
    permissions,
    site,
  };

  const hasPanelAccess = Boolean(user && (user.role === "admin" || permissions.length > 0));
  if (hasPanelAccess) {
    const canManageSite = user?.role === "admin" || permissions.includes("site:manage");
    const [resourcesRes, migrationsRes] = await Promise.all([
      coreApi.getAdminResourcesManifest().catch(() => null),
      canManageSite ? coreApi.getMigrationStatus().catch(() => null) : Promise.resolve(null),
    ]);
    if (resourcesRes?.resources) {
      fallback.resourceManifests = resourcesRes.resources;
    }
    if (migrationsRes) {
      fallback.pendingMigrations = {
        names: migrationsRes.pending,
        count: migrationsRes.pending.length,
      };
    }
  }

  return applyBootstrapResponse(fallback);
}

export function loadAdminBootstrap(force = false): Promise<AdminBootstrapResponse> {
  if (!force && adminBootstrapState.loaded) {
    return Promise.resolve(buildCurrentSnapshot());
  }
  if (!force && bootstrapInFlight) {
    return bootstrapInFlight;
  }

  bootstrapInFlight = (async () => {
    try {
      const res = await apiRequest<AdminBootstrapResponse>("/api/v1/admin/bootstrap");
      return await applyBootstrapResponse(res);
    } catch (err) {
      if (isBootstrapUnsupportedError(err)) {
        return await loadLegacyBootstrapFallback();
      }
      throw err;
    }
  })().finally(() => {
    bootstrapInFlight = null;
  });

  return bootstrapInFlight;
}

export function resetAdminBootstrap(): void {
  bootstrapInFlight = null;
  resetAdminBootstrapState();
}

export { adminBootstrapState, patchAdminBootstrapSite };
