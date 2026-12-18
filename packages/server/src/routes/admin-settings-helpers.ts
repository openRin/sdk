import type {
  AdminSettingsResponse,
  BuiltinNavItemDTO,
  FeatureManifest,
  InferOutput,
  PublicSiteConfig,
  ThemeMetadata,
  UpdateSiteSettingsSchema,
} from "@openrin/contracts";
import {
  parseLockedModuleIds,
  parseSiteSettingsRows,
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
import { hashBuiltinNavSignature, normalizeNavigationConfig } from "./admin-settings-nav.ts";

const RAW_HTML_TAG_RE =
  /<\s*(?:!doctype|html|div|section|footer|nav|header|main|article|aside|p|span|a|img|svg|style|script|link|iframe|ul|ol|li|table|br|hr)\b/i;

const SAFE_LINK_HREF_RE = /^(?:https?:\/\/|\/(?!\/)|mailto:)/i;

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderInlineMarkdown(text: string): string {
  const tokens: string[] = [];
  const stash = (html: string): string => `<rin:${tokens.push(html) - 1}>`;

  let out = escapeHtml(text);
  out = out.replace(/`([^`\r\n]+)`/g, (_, code: string) => stash(`<code>${code}</code>`));
  out = out.replace(/\[([^[\]\r\n]+)\]\(([^\s()<>]+)\)/g, (match, label: string, href: string) => {
    if (!SAFE_LINK_HREF_RE.test(href)) return match;
    const safeHref = href.replace(/"/g, "&quot;");
    return `${stash(`<a href="${safeHref}">`)}${label}</a>`;
  });
  out = out
    .replace(/\*\*([^*\r\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^\s*\r\n](?:[^*\r\n]*[^\s*\r\n])?)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/\r?\n/g, "<br>");
  return out.replace(/<rin:(\d+)>/g, (_, idx: string) => tokens[Number(idx)] ?? "");
}

export function renderSiteFooterHtml(footerMd: string): string {
  const trimmed = footerMd.trim();
  if (!trimmed) {
    return "";
  }
  if (RAW_HTML_TAG_RE.test(footerMd)) {
    return footerMd;
  }
  return trimmed
    .split(/\r?\n[ \t]*\r?\n+/)
    .map((paragraph) => `<p>${renderInlineMarkdown(paragraph.trim())}</p>`)
    .join("\n");
}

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
  const etag = `W/"admin-settings-e${site.cacheEpoch}-${r2?.bindingName ?? "none"}-${workersAi?.bindingName ?? "none"}-${bundleSig}-${lockSig}-${secSig}-${navSig}"`;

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
      siteFavicon: site.siteFavicon ?? "",
      siteFooter: siteFooter.footerMd ?? "",
      pageSize: site.pageSize,
      i18n: site.i18n,
      activeThemeId: activeTheme?.id ?? site.activeThemeId,
      themeSettings: resolvedThemeSettings,
      themes: [...themes],
      modules: resolveBundledModuleStates(site.modules, moduleManifests, lockedIds),
      moduleManifests: effectiveManifests,
      corsOrigins,
      navigation: site.navigation ?? null,
      builtinNavItems: [...builtinNavItems],
      sections,
    },
  };
}

export async function collectSiteSettingsPatch(params: {
  input: InferOutput<typeof UpdateSiteSettingsSchema>;
  env: RinEnv;
  reqUrl: string;
  host?: ServerPluginHost;
}): Promise<{
  updates: SiteSettingBatchEntry[];
  preserveSecrets: PreserveSecretEntry[];
  touchedSections: AdminSettingsSection[];
}> {
  const { input, env, reqUrl, host } = params;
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
  if (input.siteAvatar !== undefined) {
    updates.push({ key: SETTING_KEYS.SITE_AVATAR, value: input.siteAvatar, isPublic: true });
  }
  if (input.siteFavicon !== undefined) {
    updates.push({ key: SETTING_KEYS.SITE_FAVICON, value: input.siteFavicon, isPublic: true });
  }
  if (input.siteFooter !== undefined) {
    const footerMd = input.siteFooter;
    const footerHtml = renderSiteFooterHtml(footerMd);
    updates.push({
      key: SETTING_KEYS.SITE_FOOTER,
      value: { footerMd, footerHtml },
      isPublic: true,
    });
  }
  if (input.pageSize !== undefined) {
    updates.push({ key: SETTING_KEYS.SITE_PAGE_SIZE, value: input.pageSize, isPublic: true });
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
      value: input.navigation === null ? null : normalizeNavigationConfig(input.navigation),
      isPublic: true,
    });
  }

  const envRecord = env as unknown as Record<string, unknown>;
  const touchedSections: AdminSettingsSection[] = [];
  const sectionEntries = Object.entries(input.sections ?? {});
  if (sectionEntries.length > 0) {
    const sectionsList = await collectSettingsSections(host);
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
      for (const sec of matching) {
        const prevUpdates = updates.length;
        const prevSecrets = preserveSecrets.length;
        await sec.write({ input: secInput, env: envRecord, reqUrl, updates, preserveSecrets });
        if (updates.length > prevUpdates || preserveSecrets.length > prevSecrets) {
          touchedSections.push(sec);
        }
      }
    }
  }

  return { updates, preserveSecrets, touchedSections };
}
