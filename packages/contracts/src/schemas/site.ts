import type { I18nSettings } from "../i18n/locales.ts";
import type { AdminMenuItemConfig } from "./admin-menu.ts";
import type { UserDTO } from "./auth.ts";
import type { ModuleStateMap } from "./features.ts";
import type { Permission } from "./roles.ts";
import type { SiteNavItemConfig } from "./site-nav.ts";
import type { ThemeMetadata, ThemeSettingValues } from "./themes.ts";

export interface SiteFaviconVariants {
  sm?: string;
  md?: string;
  apple?: string;
}

export interface SiteAvatarVariants {
  sm?: string;
  md?: string;
}

export interface PublicSiteConfig {
  initialized: boolean;
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  siteAvatarVariants?: SiteAvatarVariants;
  siteFavicon?: string;
  siteFaviconVariants?: SiteFaviconVariants;
  footerHtml?: string;
  siteHead?: string;
  activeThemeId: string;
  themeSettings: ThemeSettingValues;
  i18n: I18nSettings;
  modules: ModuleStateMap;
  cacheEpoch: number;
  pageSize: number;
  blurhashEnabled?: boolean;
  turnstileSiteKey?: string;
  navigation?: SiteNavItemConfig[];
  publicSettings?: Record<string, unknown>;
}

export interface SiteBootstrapResponse {
  site: PublicSiteConfig;
  themes: ThemeMetadata[];
}

export interface SetupStatusResponse {
  initialized: boolean;
  embeddedAdminEnabled: boolean;
}

export const HEALTH_BINDING_KEYS = [
  "db",
  "r2",
  "siteMirror",
  "queue",
  "images",
  "rateLimiter",
  "ai",
  "analyticsEngine",
  "email",
] as const;

export type HealthBindingKey = (typeof HEALTH_BINDING_KEYS)[number];

export interface HealthBindingsStatus {
  db: boolean;
  r2: boolean;
  siteMirror: boolean;
  queue: boolean;
  images: boolean;
  rateLimiter: boolean;
  ai: boolean;
  analyticsEngine: boolean;
  email?: boolean;
}

export interface HealthBindingNames {
  r2?: string | null;
  siteMirror?: string | null;
  queue?: string | null;
  images?: string | null;
  rateLimiter?: string | null;
  ai?: string | null;
  analyticsEngine?: string | null;
  email?: string | null;
}

export interface HealthResponse {
  ok: boolean;
  initialized: boolean;
  version: string;
  embeddedAdminEnabled: boolean;
  bindings: HealthBindingsStatus;
  bindingNames?: HealthBindingNames;
  declaredBindings?: HealthBindingKey[];
}

export interface AdminBootstrapSiteDTO {
  siteName: string;
  siteFavicon: string;
  siteFaviconVariants?: SiteFaviconVariants;
  modules: ModuleStateMap;
  cacheEpoch: number;
  activeThemeId: string | null;
  timezone?: string;
  adminMenu?: AdminMenuItemConfig[] | null;
}

export interface AdminBootstrapMigrationsDTO {
  names: string[];
  count: number;
}

export interface AdminBootstrapResponse {
  initialized: boolean;
  user: UserDTO | null;
  permissions: Permission[];
  site: AdminBootstrapSiteDTO;
  resourceManifests?: unknown[];
  pendingMigrations?: AdminBootstrapMigrationsDTO;
  moduleLabels?: Record<string, string>;
}
