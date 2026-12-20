import { type RegisteredAdminSlotItem, resolveAdminPluginMeta } from "@openrin/admin-runtime";
import type { AdminSettingsGroup } from "@openrin/plugin-kernel/admin";
import {
  matchesSearchTerms,
  parseSearchTerms,
  type SectionDomSearchMap,
} from "./settings-search.ts";

export const SETTINGS_GROUP_ORDER: readonly AdminSettingsGroup[] = [
  "general",
  "content",
  "security",
  "performance",
  "extensions",
];

export const SETTINGS_GROUP_TITLE_KEYS: Readonly<Record<AdminSettingsGroup, string>> = {
  general: "adminSettings.groupGeneral",
  content: "adminSettings.groupContent",
  security: "adminSettings.groupSecurity",
  performance: "adminSettings.groupPerformance",
  extensions: "adminSettings.groupExtensions",
};

interface KnownSlotFallback {
  readonly i18nKey?: string;
  readonly group: AdminSettingsGroup;
  readonly keywords?: readonly string[];
}

const KNOWN_SLOT_FALLBACKS: Readonly<Record<string, KnownSlotFallback>> = {
  "general-settings": {
    i18nKey: "adminSettings.generalSection",
    group: "general",
    keywords: ["site", "name", "avatar", "favicon", "footer", "locale", "language", "timezone"],
  },
  "navigation-settings": {
    i18nKey: "adminSettings.navSection",
    group: "general",
    keywords: ["nav", "menu", "header", "link"],
  },
  "admin-menu-settings": {
    i18nKey: "adminSettings.adminMenuSection",
    group: "general",
    keywords: ["admin", "sidebar", "menu", "drag", "group", "folder"],
  },
  "advanced-settings": {
    i18nKey: "adminSettings.advancedSection",
    group: "general",
    keywords: ["cors", "origin", "advanced"],
  },
  "turnstile-settings": {
    i18nKey: "adminSettings.moderationSection",
    group: "security",
    keywords: ["turnstile", "captcha", "bot", "spam"],
  },
  "oauth-oidc-settings": {
    i18nKey: "oauthOidc.sectionTitle",
    group: "security",
    keywords: ["oauth", "oauth2", "oidc", "sso", "github", "login", "auth"],
  },
  "media-storage": {
    i18nKey: "adminSettings.s3Section",
    group: "content",
    keywords: ["media", "storage", "r2", "s3"],
  },
  "entries-ai": {
    i18nKey: "adminSettings.aiSection",
    group: "content",
    keywords: ["ai", "summary", "llm", "workers ai"],
  },
};

function inferFallbackGroup(slot: RegisteredAdminSlotItem): AdminSettingsGroup {
  const id = slot.id.toLowerCase();
  if (/(mirror|cache|cdn|perf)/.test(id)) return "performance";
  if (/(auth|oauth|turnstile|security|captcha)/.test(id)) return "security";
  if (/(reading|storage|media|comment|friend|entries|ai)/.test(id)) return "content";
  return "extensions";
}

function inferDynamicSectionKey(slotId: string): string | undefined {
  const parts = slotId.split("-").filter(Boolean);
  if (parts.length === 0) return undefined;
  const base = parts[parts.length - 1] === "settings" ? parts.slice(0, -1) : parts;
  if (base.length === 0) return undefined;
  const camel = base
    .map((p, idx) => (idx === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1)))
    .join("");
  return `adminSettings.${camel}Section`;
}

export interface ResolvedSettingsSection {
  readonly id: string;
  readonly slot: RegisteredAdminSlotItem;
  readonly title: string;
  readonly group: AdminSettingsGroup;
  readonly pluginId?: string;
  readonly searchText: string;
}

export interface SettingsNavGroup {
  readonly group: AdminSettingsGroup;
  readonly titleKey: string;
  readonly items: readonly ResolvedSettingsSection[];
}

export function resolveSettingsSections(
  slots: readonly RegisteredAdminSlotItem[],
  locale: string,
  tryT: (key: string) => string | undefined,
): ResolvedSettingsSection[] {
  return slots.map((slot) => {
    const fallback = KNOWN_SLOT_FALLBACKS[slot.id];
    const pluginMeta = slot.pluginId
      ? resolveAdminPluginMeta(slot.pluginId, locale, tryT)
      : undefined;
    const explicitTitle = slot.titleKey ? tryT(slot.titleKey) : undefined;
    const fallbackTitle = fallback?.i18nKey ? tryT(fallback.i18nKey) : undefined;
    const dynamicKey = inferDynamicSectionKey(slot.id);
    const dynamicTitle = dynamicKey ? tryT(dynamicKey) : undefined;
    const title = explicitTitle ?? fallbackTitle ?? dynamicTitle ?? pluginMeta?.name ?? slot.id;
    const isExternalPlugin = Boolean(
      slot.pluginId && slot.pluginId !== "admin-console" && pluginMeta && !pluginMeta.builtin,
    );
    const group: AdminSettingsGroup = isExternalPlugin
      ? "extensions"
      : (slot.group ?? fallback?.group ?? inferFallbackGroup(slot));
    const searchTokens = [
      title,
      slot.id,
      slot.pluginId ?? "",
      pluginMeta?.name ?? "",
      ...(slot.keywords ?? []),
      ...(fallback?.keywords ?? []),
    ];
    return {
      id: slot.id,
      slot,
      title,
      group,
      pluginId: slot.pluginId,
      searchText: searchTokens.join(" ").toLowerCase(),
    };
  });
}

export function groupSettingsSections(
  sections: readonly ResolvedSettingsSection[],
  rawQuery: string,
  domTextMap?: SectionDomSearchMap,
): {
  matched: ResolvedSettingsSection[];
  groups: SettingsNavGroup[];
} {
  const terms = parseSearchTerms(rawQuery);
  const matched =
    terms.length > 0
      ? sections.filter((section) => {
          const domEntry = domTextMap?.[section.id];
          if (domEntry && !domEntry.hasContent) {
            return false;
          }
          const haystack = domEntry?.text
            ? `${section.searchText} ${domEntry.text}`
            : section.searchText;
          return matchesSearchTerms(haystack, terms);
        })
      : [...sections];
  const groups: SettingsNavGroup[] = [];
  for (const group of SETTINGS_GROUP_ORDER) {
    const items = matched.filter((item) => item.group === group);
    if (items.length > 0) {
      groups.push({
        group,
        titleKey: SETTINGS_GROUP_TITLE_KEYS[group],
        items,
      });
    }
  }
  return { matched, groups };
}

export function resolveQuerySection(raw: unknown): string {
  if (typeof raw === "string") return raw;
  return Array.isArray(raw) && typeof raw[0] === "string" ? raw[0] : "";
}

export function resolveLastVisibleSectionId(
  sections: readonly ResolvedSettingsSection[],
  isSearching: boolean,
  activeSectionId: string,
  matchedIds: ReadonlySet<string>,
): string {
  if (!isSearching) return activeSectionId;
  for (let i = sections.length - 1; i >= 0; i -= 1) {
    const candidate = sections[i];
    if (candidate && matchedIds.has(candidate.id)) return candidate.id;
  }
  return "";
}
