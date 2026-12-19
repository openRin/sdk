import type { AdminBootstrapMigrationsDTO, AdminBootstrapSiteDTO } from "@openrin/contracts";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
import { reactive } from "vue";

export const adminBootstrapState = reactive({
  loaded: false,
  site: null as AdminBootstrapSiteDTO | null,
  resourceManifests: null as ResourceUiManifest[] | null,
  moduleLabels: {} as Record<string, string>,
  hasPendingMigrations: false,
  pendingMigrations: null as AdminBootstrapMigrationsDTO | null,
});

export function patchAdminBootstrapSite(patch: Partial<AdminBootstrapSiteDTO>): void {
  if (!adminBootstrapState.site) return;
  adminBootstrapState.site = {
    ...adminBootstrapState.site,
    ...patch,
    ...(patch.siteFaviconVariants ? { siteFaviconVariants: { ...patch.siteFaviconVariants } } : {}),
    ...(patch.modules
      ? { modules: { ...adminBootstrapState.site.modules, ...patch.modules } }
      : {}),
  };
}

export function resetAdminBootstrapState(): void {
  adminBootstrapState.loaded = false;
  adminBootstrapState.site = null;
  adminBootstrapState.resourceManifests = null;
  adminBootstrapState.moduleLabels = {};
  adminBootstrapState.hasPendingMigrations = false;
  adminBootstrapState.pendingMigrations = null;
}
