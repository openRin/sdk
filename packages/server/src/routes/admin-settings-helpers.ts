import type {
  AdminMenuItemConfig,
  AdminSettingsResponse,
  BuiltinNavItemDTO,
  FeatureManifest,
  InferOutput,
  PublicSiteConfig,
  ThemeMetadata,
  UpdateSiteSettingsSchema,
} from "@openrin/contracts";
import {
  normalizeSiteAvatarVariants,
  normalizeSiteFaviconVariants,
  parseLockedModuleIds,
  parseSiteSettingsRows,
  renderSiteFooterHtml,
  resolveBundledModuleStates,
  SETTING_KEYS,
  type SiteSettingBatchEntry,
} from "@openrin/core";
import type { AdminSettingsSection, PreserveSecretEntry } from "@openrin/plugin-kernel/server";
import { resolveThemeSettings } from "@openrin/theme-sdk";
import { resolveR2Bucket, resolveWorkersAi } from "../bindings/cf-bindings.ts";
import type { RinEnv } from "../env.ts";
import { HOST_SETTINGS_SECTIONS } from "../host/host-settings-sections.ts";
import type { ServerPluginHost } from "../host/plugin-host.ts";
import { AppError } from "../infra/errors.ts";
import {
  DEFAULT_SITE_FOOTER,
  type StoredSiteFooter,
  validateOriginUrl,
} from "../infra/settings-store.ts";
import { safeJsonParse } from "../infra/utils.ts";
import { hashAdminMenuSignature, normalizeAdminMenuConfig } from "./admin-settings-admin-menu.ts";
import { hashBuiltinNavSignature, normalizeNavigationConfig } from "./admin-settings-nav.ts";

async function dispatchSettingsBeforeSave(
  host: ServerPluginHost | undefined,
  payload: {
    sections: Record<string, Record<string, unknown>>;
    env: Record<string, unknown>;
    reqUrl: string;
    prevByKey: ReadonlyMap<string, string>;
  },
): Promise<Record<string, Record<string, unknown>>> {
  if (!host) return payload.sections;
  try {
    const out = await host.kernel.events.waterfall("settings:before-save", payload);
    return (out?.sections ?? payload.sections) as Record<string, Record<string, unknown>>;
  } catch (err) {
    console.error("[settings] settings:before-save hook failed:", err);
    return payload.sections;
  }
}

export { renderSiteFooterHtml };

export interface RawSettingRow {
  key: string;
  value_json: string;
  is_public?: number;
}

export async function collectSettingsSections(
  host?: ServerPluginHost,
): Promise<readonly AdminSettingsSection[]> {
  if (!host) return HOST_SETTINGS_SECTIONS;
  const pluginSections = await host.kernel.events.waterfall("admin:settings-sections", []);
  return [...HOST_SETTINGS_SECTIONS, ...pluginSections];
}

export function buildAdminSettingsResponse(params: {
  env: RinEnv;
  byKey: ReadonlyMap<string, string>;
  publicRows: ReadonlyArray<{ key: string; valueJson: string }>;
  site?: PublicSiteConfig;
  sectionsList: readonly AdminSettingsSection[];
  builtinNavItems?: readonly BuiltinNavItemDTO[];
  themes: readonly ThemeMetadata[];
  moduleManifests: readonly FeatureManifest[];
  staticLockedIds: readonly string[];
  bundleSig: string;
}): { etag: string; payload: AdminSettingsResponse } {
  const {
    env,
    byKey,
    publicRows,
    sectionsList,
    builtinNavItems = [],
    themes,
    moduleManifests,
    staticLockedIds,
    bundleSig,
  } = params;
  const site = params.site ?? parseSiteSettingsRows(publicRows);
  const r2 = resolveR2Bucket(env);
  const workersAi = resolveWorkersAi(env);
  const lockedIds = parseLockedModuleIds(env.RIN_FORCE_PLUGINS, moduleManifests, staticLockedIds);
  const lockSig = [...lockedIds].sort().join(",");
  const secSig = sectionsList.map((s) => s.id).join(",");
  const navSig = hashBuiltinNavSignature(builtinNavItems);
  const adminMenuRaw = byKey.get(SETTING_KEYS.ADMIN_MENU);
  const adminMenuParsed = safeJsonParse<AdminMenuItemConfig[] | null>(adminMenuRaw, null);
  const adminMenu = Array.isArray(adminMenuParsed) ? adminMenuParsed : null;
  const adminMenuSig = hashAdminMenuSignature(adminMenuRaw);
  const etag = `W/"admin-settings-e${site.cacheEpoch}-${r2?.bindingName ?? "none"}-${workersAi?.bindingName ?? "none"}-${bundleSig}-${lockSig}-${secSig}-${navSig}-${adminMenuSig}"`;

  const corsOrigins = safeJsonParse<string[]>(byKey.get(SETTING_KEYS.ADMIN_CORS_ORIGINS), []);
  const siteFooter = safeJsonParse<StoredSiteFooter>(
    byKey.get(SETTING_KEYS.SITE_FOOTER),
    DEFAULT_SITE_FOOTER,
  );
  const activeTheme = themes.find((t) => t.id === site.activeThemeId) ?? themes[0];
  const resolvedThemeSettings = activeTheme
    ? resolveThemeSettings(activeTheme.settingsSchema, site.themeSettings)
    : site.themeSettings;
  const effectiveManifests = moduleManifests.map((m) =>
    lockedIds.has(m.id) ? { ...m, locked: true } : m,
  );

  const envRecord = env as unknown as Record<string, unknown>;
  const sections: Record<string, Record<string, unknown>> = {};
  for (const sec of sectionsList) {
    const val = sec.read({ byKey, env: envRecord });
    sections[sec.id] = { ...(sections[sec.id] ?? {}), ...val };
  }

  return {
    etag,
    payload: {
      siteName: site.siteName,
      siteDescription: site.siteDescription,
      siteAvatar: site.siteAvatar,
      siteAvatarVariants: site.siteAvatarVariants ?? {},
      siteFavicon: site.siteFavicon ?? "",
      siteFaviconVariants: site.siteFaviconVariants ?? {},
      siteFooter: siteFooter.footerMd ?? "",
      siteHead: site.siteHead ?? "",
      pageSize: site.pageSize,
      blurhashEnabled: site.blurhashEnabled ?? true,
      i18n: site.i18n,
      activeThemeId: activeTheme?.id ?? site.activeThemeId,
      themeSettings: resolvedThemeSettings,
      themes: [...themes],
      modules: resolveBundledModuleStates(site.modules, moduleManifests, lockedIds),
      moduleManifests: effectiveManifests,
      corsOrigins,
      navigation: site.navigation ?? null,
      builtinNavItems: [...builtinNavItems],
      adminMenu,
      sections,
    },
  };
}

function pushAssetVariantsPatch<T extends object>(params: {
  updates: SiteSettingBatchEntry[];
  key: string;
  variantsKey: string;
  nextUrl: string | undefined;
  nextVariants: unknown;
  prevByKey: ReadonlyMap<string, string> | undefined;
  normalize: (raw: unknown) => T;
}): void {
  const { updates, key, variantsKey, nextUrl, nextVariants, prevByKey, normalize } = params;
  const prevUrl = prevByKey ? safeJsonParse<string>(prevByKey.get(key), "").trim() : undefined;

  if (nextUrl !== undefined) {
    updates.push({ key, value: nextUrl, isPublic: true });
    if (!nextUrl) {
      updates.push({ key: variantsKey, value: {}, isPublic: true });
      return;
    }
  }

  if (nextVariants !== undefined) {
    const resolved = nextUrl === undefined && prevByKey && !prevUrl ? {} : normalize(nextVariants);
    updates.push({ key: variantsKey, value: resolved, isPublic: true });
  } else if (nextUrl !== undefined && prevByKey && nextUrl !== prevUrl) {
    updates.push({ key: variantsKey, value: {}, isPublic: true });
  }
}

export async function collectSiteSettingsPatch(params: {
  input: InferOutput<typeof UpdateSiteSettingsSchema>;
  env: RinEnv;
  reqUrl: string;
  host?: ServerPluginHost;
  prevByKey?: ReadonlyMap<string, string>;
}): Promise<{
  updates: SiteSettingBatchEntry[];
  preserveSecrets: PreserveSecretEntry[];
  touchedSections: AdminSettingsSection[];
  sectionKeys: Map<string, string[]>;
  sectionsList: readonly AdminSettingsSection[];
  effectiveSections?: Record<string, Record<string, unknown>>;
}> {
  const { input, env, reqUrl, host, prevByKey } = params;
  const updates: SiteSettingBatchEntry[] = [];
  const preserveSecrets: PreserveSecretEntry[] = [];

  if (input.siteName !== undefined) {
    updates.push({ key: SETTING_KEYS.SITE_NAME, value: input.siteName, isPublic: true });
  }
  if (input.siteDescription !== undefined) {
    updates.push({
      key: SETTING_KEYS.SITE_DESCRIPTION,
      value: input.siteDescription,
      isPublic: true,
    });
  }
  pushAssetVariantsPatch({
    updates,
    key: SETTING_KEYS.SITE_AVATAR,
    variantsKey: SETTING_KEYS.SITE_AVATAR_VARIANTS,
    nextUrl: input.siteAvatar,
    nextVariants: input.siteAvatarVariants,
    prevByKey,
    normalize: normalizeSiteAvatarVariants,
  });
  pushAssetVariantsPatch({
    updates,
    key: SETTING_KEYS.SITE_FAVICON,
    variantsKey: SETTING_KEYS.SITE_FAVICON_VARIANTS,
    nextUrl: input.siteFavicon,
    nextVariants: input.siteFaviconVariants,
    prevByKey,
    normalize: normalizeSiteFaviconVariants,
  });
  if (input.siteFooter !== undefined) {
    const footerMd = input.siteFooter;
    const footerHtml = renderSiteFooterHtml(footerMd);
    updates.push({
      key: SETTING_KEYS.SITE_FOOTER,
      value: { footerMd, footerHtml },
      isPublic: true,
    });
  }
  if (input.siteHead !== undefined) {
    updates.push({ key: SETTING_KEYS.SITE_HEAD, value: input.siteHead, isPublic: true });
  }
  if (input.pageSize !== undefined) {
    updates.push({ key: SETTING_KEYS.SITE_PAGE_SIZE, value: input.pageSize, isPublic: true });
  }
  if (input.blurhashEnabled !== undefined) {
    updates.push({
      key: SETTING_KEYS.SITE_BLURHASH_ENABLED,
      value: input.blurhashEnabled,
      isPublic: true,
    });
  }
  if (input.i18n !== undefined) {
    const enabled = input.i18n.enabledLocales.includes(input.i18n.defaultLocale)
      ? input.i18n.enabledLocales
      : [input.i18n.defaultLocale, ...input.i18n.enabledLocales];
    const timezone = input.i18n.timezone?.trim() || undefined;
    updates.push({
      key: SETTING_KEYS.I18N_CONFIG,
      value: {
        defaultLocale: input.i18n.defaultLocale,
        enabledLocales: enabled,
        showUntranslatedInList: input.i18n.showUntranslatedInList,
        ...(timezone ? { timezone } : {}),
      },
      isPublic: true,
    });
  }
  if (input.corsOrigins !== undefined) {
    const normalized = [...new Set(input.corsOrigins.map(validateOriginUrl))];
    updates.push({ key: SETTING_KEYS.ADMIN_CORS_ORIGINS, value: normalized, isPublic: false });
  }
  if (input.navigation !== undefined) {
    updates.push({
      key: SETTING_KEYS.SITE_NAVIGATION,
      value: input.navigation === null ? null : await normalizeNavigationConfig(input.navigation),
      isPublic: true,
    });
  }
  if (input.adminMenu !== undefined) {
    updates.push({
      key: SETTING_KEYS.ADMIN_MENU,
      value: input.adminMenu === null ? null : normalizeAdminMenuConfig(input.adminMenu),
      isPublic: false,
    });
  }

  const envRecord = env as unknown as Record<string, unknown>;
  const touchedSections: AdminSettingsSection[] = [];
  const sectionKeys = new Map<string, string[]>();
  let sectionsList: readonly AdminSettingsSection[] = [];
  let effectiveSections: Record<string, Record<string, unknown>> | undefined;
  const rawSections = input.sections;
  if (rawSections && Object.keys(rawSections).length > 0) {
    const clonedSections: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of Object.entries(rawSections)) {
      clonedSections[k] = v && typeof v === "object" && !Array.isArray(v) ? { ...v } : (v as never);
    }
    const nextSections = await dispatchSettingsBeforeSave(host, {
      sections: clonedSections,
      env: envRecord,
      reqUrl,
      prevByKey: prevByKey ?? new Map(),
    });
    effectiveSections = nextSections;
    const sectionEntries = Object.entries(nextSections);
    sectionsList = await collectSettingsSections(host);
    const byId = new Map<string, AdminSettingsSection[]>();
    for (const sec of sectionsList) {
      const list = byId.get(sec.id);
      if (list) list.push(sec);
      else byId.set(sec.id, [sec]);
    }
    for (const [secId, secInput] of sectionEntries) {
      const matching = byId.get(secId);
      if (!matching || !secInput || typeof secInput !== "object" || Array.isArray(secInput)) {
        throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
      }
      const keysForSection: string[] = [];
      for (const sec of matching) {
        const prevUpdates = updates.length;
        const prevSecrets = preserveSecrets.length;
        await sec.write({
          input: secInput,
          env: envRecord,
          reqUrl,
          updates,
          preserveSecrets,
          prevByKey,
        });
        for (let i = prevUpdates; i < updates.length; i++) keysForSection.push(updates[i]!.key);
        for (let i = prevSecrets; i < preserveSecrets.length; i++) {
          keysForSection.push(preserveSecrets[i]!.key);
        }
        if (updates.length > prevUpdates || preserveSecrets.length > prevSecrets) {
          touchedSections.push(sec);
        }
      }
      sectionKeys.set(secId, keysForSection);
    }
  }

  return {
    updates,
    preserveSecrets,
    touchedSections,
    sectionKeys,
    sectionsList,
    effectiveSections,
  };
}
