import {
  type I18nSettings,
  I18nSettingsSchema,
  type SupportedLocale,
  SupportedLocaleSchema,
} from "../i18n/locales.ts";
import * as v from "../validate.ts";
import {
  type AdminMenuItemConfig,
  MAX_ADMIN_MENU_GROUP_CHILDREN,
  MAX_ADMIN_MENU_ITEMS,
} from "./admin-menu.ts";
import type { FeatureManifest, ModuleStateMap } from "./features.ts";
import { PLUGIN_ID_REGEX } from "./plugins.ts";
import type { SiteAvatarVariants, SiteFaviconVariants } from "./site.ts";
import {
  type BuiltinNavItemDTO,
  MAX_NAV_GROUP_CHILDREN,
  MAX_NAV_ICON_LENGTH,
  MAX_NAV_TOOLTIP_LENGTH,
  type SiteNavItemConfig,
} from "./site-nav.ts";
import type { ThemeMetadata, ThemeSettingValues } from "./themes.ts";

export interface AdminStorageConfig {
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessHost: string;
  s3AccessKeyId: string;
  s3ForcePathStyle: boolean;
  s3Folder: string;
  hasSecretKey: boolean;
  r2Bound: boolean;
  r2BindingName: string | null;
}

export const DEFAULT_WORKERS_AI_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export interface AdminAiConfig {
  apiUrl: string;
  model: string;
  workersAiModel: string;
  prompt: string;
  hasApiKey: boolean;
  workersAiBound: boolean;
  workersAiBindingName: string | null;
}

export interface AdminWebhookConfig {
  url: string;
  hasSecret: boolean;
}

export interface AdminTurnstileConfig {
  enabled: boolean;
  siteKey: string;
  hasSecretKey: boolean;
}

export interface AdminSettingsResponse {
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  siteAvatarVariants?: SiteAvatarVariants;
  siteFavicon: string;
  siteFaviconVariants?: SiteFaviconVariants;
  siteFooter: string;
  siteHead: string;
  pageSize: number;
  blurhashEnabled?: boolean;
  i18n: I18nSettings;
  activeThemeId: string;
  themeSettings: ThemeSettingValues;
  themes: ThemeMetadata[];
  modules: ModuleStateMap;
  moduleManifests?: FeatureManifest[];
  corsOrigins: string[];
  navigation: SiteNavItemConfig[] | null;
  builtinNavItems: BuiltinNavItemDTO[];
  adminMenu?: AdminMenuItemConfig[] | null;
  sections: Record<string, Record<string, unknown>>;
}

const SiteNavLabelsSchema: v.Schema<Partial<Record<SupportedLocale, string>>> = v.record(
  SupportedLocaleSchema,
  v.pipe(v.string(), v.trim(), v.maxLength(80)),
) as v.Schema<Partial<Record<SupportedLocale, string>>>;

const navItemBaseFields = {
  id: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  target: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(120))),
  href: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(512))),
  label: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(80))),
  labels: v.optional(SiteNavLabelsSchema),
  visible: v.boolean(),
  external: v.optional(v.boolean()),
  icon: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(MAX_NAV_ICON_LENGTH))),
  activeIcon: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(MAX_NAV_ICON_LENGTH))),
  iconOnly: v.optional(v.boolean()),
  tooltip: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(MAX_NAV_TOOLTIP_LENGTH))),
};

export const SiteNavLeafItemConfigSchema = v.object({
  ...navItemBaseFields,
  kind: v.picklist(["builtin", "custom"] as const),
});

export const SiteNavItemConfigSchema = v.object({
  ...navItemBaseFields,
  kind: v.picklist(["builtin", "custom", "group", "divider"] as const),
  children: v.optional(
    v.pipe(v.array(SiteNavLeafItemConfigSchema), v.maxLength(MAX_NAV_GROUP_CHILDREN)),
  ),
});

export const AdminMenuLeafItemConfigSchema = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  kind: v.literal("item"),
  visible: v.boolean(),
});

export const AdminMenuGroupItemConfigSchema = v.object({
  id: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  kind: v.literal("group"),
  label: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(80))),
  labels: v.optional(SiteNavLabelsSchema),
  visible: v.boolean(),
  collapsed: v.optional(v.boolean()),
  children: v.optional(
    v.pipe(v.array(AdminMenuLeafItemConfigSchema), v.maxLength(MAX_ADMIN_MENU_GROUP_CHILDREN)),
  ),
});

export const AdminMenuItemConfigSchema = v.union([
  AdminMenuLeafItemConfigSchema,
  AdminMenuGroupItemConfigSchema,
]);

const VariantUrlSchema = v.pipe(v.string(), v.trim(), v.maxLength(512));

export const SiteFaviconVariantsSchema = v.object({
  sm: v.optional(VariantUrlSchema),
  md: v.optional(VariantUrlSchema),
  apple: v.optional(VariantUrlSchema),
});

export const SiteAvatarVariantsSchema = v.object({
  sm: v.optional(VariantUrlSchema),
  md: v.optional(VariantUrlSchema),
});

export const UpdateSiteSettingsSchema = v.object({
  siteName: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))),
  siteDescription: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240))),
  siteAvatar: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(512))),
  siteAvatarVariants: v.optional(SiteAvatarVariantsSchema),
  siteFavicon: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(512))),
  siteFaviconVariants: v.optional(SiteFaviconVariantsSchema),
  siteFooter: v.optional(v.pipe(v.string(), v.maxLength(131072))),
  siteHead: v.optional(v.pipe(v.string(), v.maxLength(65536))),
  pageSize: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50))),
  blurhashEnabled: v.optional(v.boolean()),
  i18n: v.optional(I18nSettingsSchema),
  corsOrigins: v.optional(v.array(v.pipe(v.string(), v.trim(), v.minLength(1)))),
  navigation: v.optional(v.nullable(v.pipe(v.array(SiteNavItemConfigSchema), v.maxLength(50)))),
  adminMenu: v.optional(
    v.nullable(v.pipe(v.array(AdminMenuItemConfigSchema), v.maxLength(MAX_ADMIN_MENU_ITEMS))),
  ),
  sections: v.optional(v.record(v.string(), v.record(v.string(), v.unknown()))),
});

export const UpdateModulesSchema = v.object({
  modules: v.record(v.pipe(v.string(), v.trim(), v.regex(PLUGIN_ID_REGEX)), v.boolean()),
});

export const UpdateThemeSchema = v.object({
  activeThemeId: v.pipe(v.string(), v.trim(), v.minLength(1)),
  themeSettings: v.optional(
    v.record(v.string(), v.union([v.string(), v.number(), v.boolean()])),
    {},
  ),
});

export type UpdateSiteSettingsInput = v.InferInput<typeof UpdateSiteSettingsSchema>;
export type UpdateModulesInput = v.InferInput<typeof UpdateModulesSchema>;
export type UpdateThemeInput = v.InferInput<typeof UpdateThemeSchema>;

export interface MigrationStatusDTO {
  applied: string[];
  pending: string[];
  total: number;
}

export interface ApplyMigrationsResponseDTO {
  applied: string[];
  alreadyApplied: string[];
  pending: string[];
}
