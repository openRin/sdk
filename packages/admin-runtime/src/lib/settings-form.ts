import type {
  AdminMenuItemConfig,
  AdminSettingsResponse,
  BuiltinNavItemDTO,
  SiteAvatarVariants,
  SiteFaviconVariants,
  SiteNavItemConfig,
  SupportedLocale,
  UpdateSiteSettingsInput,
} from "@openrin/contracts";
import { toRaw } from "vue";
import { cloneAdminMenu } from "./admin-menu.ts";

export interface SettingsFormState {
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  siteAvatarVariants: SiteAvatarVariants;
  siteFavicon: string;
  siteFaviconVariants: SiteFaviconVariants;
  siteFooter: string;
  siteHead: string;
  pageSize: number;
  blurhashEnabled: boolean;
  defaultLocale: SupportedLocale;
  enabledLocales: SupportedLocale[];
  showUntranslatedInList: boolean;
  timezone: string;
  corsOriginsText: string;
  navigation: SiteNavItemConfig[] | null;
  builtinNavItems: BuiltinNavItemDTO[];
  adminMenu: AdminMenuItemConfig[] | null;
  sections: Record<string, Record<string, unknown>>;
}

function cloneLeafNavItem(item: NonNullable<SiteNavItemConfig["children"]>[number]) {
  return {
    ...item,
    ...(item.labels ? { labels: { ...item.labels } } : {}),
  };
}

function cloneNavItem(item: SiteNavItemConfig): SiteNavItemConfig {
  return {
    ...item,
    ...(item.labels ? { labels: { ...item.labels } } : {}),
    ...(item.children ? { children: item.children.map(cloneLeafNavItem) } : {}),
  };
}

export function cloneNavigation(
  items: readonly SiteNavItemConfig[] | null | undefined,
): SiteNavItemConfig[] | null {
  if (!items) return null;
  return items.map(cloneNavItem);
}

function cloneBuiltinNavItems(
  items: readonly BuiltinNavItemDTO[] | undefined,
): BuiltinNavItemDTO[] {
  if (!items) return [];
  return items.map((item) => ({
    ...item,
    labels: { ...item.labels },
  }));
}

const settingsBaselines = new WeakMap<object, SettingsFormState>();

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function cloneValue(v: unknown): unknown {
  const raw = v && typeof v === "object" ? toRaw(v) : v;
  if (Array.isArray(raw)) {
    return raw.map((item) => cloneValue(item));
  }
  if (isPlainRecord(raw)) {
    return cloneRecord(raw);
  }
  return raw;
}

function cloneRecord(obj: Record<string, unknown>): Record<string, unknown> {
  const raw = toRaw(obj);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = cloneValue(v);
  }
  return out;
}

export function ensureSettingsSection<T extends Record<string, unknown>>(
  form: SettingsFormState,
  id: string,
  defaults: T,
): T {
  const baseline = settingsBaselines.get(toRaw(form));
  const existing = form.sections[id];
  if (!existing) {
    const created = cloneRecord(defaults) as T;
    form.sections[id] = created;
    if (baseline && !baseline.sections[id]) {
      baseline.sections[id] = cloneRecord(defaults);
    }
    return form.sections[id] as T;
  }
  const baselineExisting = baseline?.sections[id];
  for (const [k, v] of Object.entries(defaults)) {
    if (existing[k] === undefined) {
      existing[k] = cloneValue(v);
      if (baselineExisting && baselineExisting[k] === undefined) {
        baselineExisting[k] = cloneValue(v);
      }
    } else if (isPlainRecord(v) && isPlainRecord(existing[k])) {
      const targetSub = existing[k];
      const baselineSub =
        baselineExisting && isPlainRecord(baselineExisting[k]) ? baselineExisting[k] : undefined;
      for (const [sk, sv] of Object.entries(v)) {
        if (targetSub[sk] === undefined) {
          targetSub[sk] = cloneValue(sv);
          if (baselineSub && baselineSub[sk] === undefined) {
            baselineSub[sk] = cloneValue(sv);
          }
        }
      }
    }
  }
  return existing as T;
}

export function createDefaultSettingsForm(): SettingsFormState {
  return {
    siteName: "",
    siteDescription: "",
    siteAvatar: "",
    siteAvatarVariants: {},
    siteFavicon: "",
    siteFaviconVariants: {},
    siteFooter: "",
    siteHead: "",
    pageSize: 10,
    blurhashEnabled: true,
    defaultLocale: "zh-CN",
    enabledLocales: ["zh-CN", "en"],
    showUntranslatedInList: true,
    timezone: "",
    corsOriginsText: "",
    navigation: null,
    builtinNavItems: [],
    adminMenu: null,
    sections: {},
  };
}

function normalizeCorsOrigins(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function snapshotSettingsForm(form: SettingsFormState): string {
  return JSON.stringify({
    siteName: form.siteName,
    siteDescription: form.siteDescription,
    siteAvatar: form.siteAvatar,
    siteAvatarVariants: form.siteAvatarVariants,
    siteFavicon: form.siteFavicon,
    siteFaviconVariants: form.siteFaviconVariants,
    siteFooter: form.siteFooter,
    siteHead: form.siteHead,
    pageSize: form.pageSize,
    blurhashEnabled: form.blurhashEnabled,
    defaultLocale: form.defaultLocale,
    enabledLocales: form.enabledLocales,
    showUntranslatedInList: form.showUntranslatedInList,
    timezone: form.timezone.trim(),
    corsOrigins: normalizeCorsOrigins(form.corsOriginsText),
    navigation: form.navigation,
    adminMenu: form.adminMenu,
    sections: form.sections,
  });
}

export function recordSettingsBaseline(form: SettingsFormState): string {
  const raw = toRaw(form);
  const baseline: SettingsFormState = {
    siteName: raw.siteName,
    siteDescription: raw.siteDescription,
    siteAvatar: raw.siteAvatar,
    siteAvatarVariants: { ...toRaw(raw.siteAvatarVariants) },
    siteFavicon: raw.siteFavicon,
    siteFaviconVariants: { ...toRaw(raw.siteFaviconVariants) },
    siteFooter: raw.siteFooter,
    siteHead: raw.siteHead,
    pageSize: raw.pageSize,
    blurhashEnabled: raw.blurhashEnabled,
    defaultLocale: raw.defaultLocale,
    enabledLocales: [...toRaw(raw.enabledLocales)],
    showUntranslatedInList: raw.showUntranslatedInList,
    timezone: raw.timezone,
    corsOriginsText: raw.corsOriginsText,
    navigation: cloneNavigation(toRaw(raw.navigation)),
    builtinNavItems: [],
    adminMenu: cloneAdminMenu(toRaw(raw.adminMenu)),
    sections: cloneRecord(toRaw(raw.sections)) as Record<string, Record<string, unknown>>,
  };
  settingsBaselines.set(raw, baseline);
  return snapshotSettingsForm(baseline);
}

export function hasSettingsFormChanges(form: SettingsFormState): boolean {
  const baseline = settingsBaselines.get(toRaw(form));
  if (!baseline) return false;
  return snapshotSettingsForm(form) !== snapshotSettingsForm(baseline);
}

export function applySettingsToForm(form: SettingsFormState, s: AdminSettingsResponse): void {
  form.siteName = s.siteName;
  form.siteDescription = s.siteDescription;
  form.siteAvatar = s.siteAvatar;
  form.siteAvatarVariants = { ...(s.siteAvatarVariants ?? {}) };
  form.siteFavicon = s.siteFavicon ?? "";
  form.siteFaviconVariants = { ...(s.siteFaviconVariants ?? {}) };
  form.siteFooter = s.siteFooter ?? "";
  form.siteHead = s.siteHead ?? "";
  form.pageSize = s.pageSize;
  form.blurhashEnabled = s.blurhashEnabled ?? true;
  form.defaultLocale = s.i18n.defaultLocale;
  form.enabledLocales = [...s.i18n.enabledLocales];
  form.showUntranslatedInList = s.i18n.showUntranslatedInList;
  form.timezone = s.i18n.timezone ?? "";
  form.corsOriginsText = s.corsOrigins.join("\n");
  form.navigation = cloneNavigation(s.navigation ?? null);
  form.builtinNavItems = cloneBuiltinNavItems(s.builtinNavItems);
  form.adminMenu = cloneAdminMenu(s.adminMenu ?? null);
  form.sections = cloneRecord(s.sections ?? {}) as Record<string, Record<string, unknown>>;
}

export function buildSettingsUpdatePayload(form: SettingsFormState): UpdateSiteSettingsInput {
  const baseline = settingsBaselines.get(toRaw(form));
  const corsOrigins = normalizeCorsOrigins(form.corsOriginsText);
  const timezone = form.timezone.trim();

  if (!baseline) {
    return {
      siteName: form.siteName,
      siteDescription: form.siteDescription,
      siteAvatar: form.siteAvatar,
      siteAvatarVariants: { ...form.siteAvatarVariants },
      siteFavicon: form.siteFavicon,
      siteFaviconVariants: { ...form.siteFaviconVariants },
      siteFooter: form.siteFooter,
      siteHead: form.siteHead,
      pageSize: form.pageSize,
      blurhashEnabled: form.blurhashEnabled,
      i18n: {
        defaultLocale: form.defaultLocale,
        enabledLocales: form.enabledLocales,
        showUntranslatedInList: form.showUntranslatedInList,
        timezone,
      },
      corsOrigins,
      navigation: cloneNavigation(form.navigation),
      adminMenu: cloneAdminMenu(form.adminMenu),
      sections: cloneRecord(form.sections) as Record<string, Record<string, unknown>>,
    };
  }

  const payload: UpdateSiteSettingsInput = {};

  if (form.siteName !== baseline.siteName) payload.siteName = form.siteName;
  if (form.siteDescription !== baseline.siteDescription) {
    payload.siteDescription = form.siteDescription;
  }
  if (form.siteAvatar !== baseline.siteAvatar) payload.siteAvatar = form.siteAvatar;
  if (JSON.stringify(form.siteAvatarVariants) !== JSON.stringify(baseline.siteAvatarVariants)) {
    payload.siteAvatarVariants = { ...form.siteAvatarVariants };
  }
  if (form.siteFavicon !== baseline.siteFavicon) payload.siteFavicon = form.siteFavicon;
  if (JSON.stringify(form.siteFaviconVariants) !== JSON.stringify(baseline.siteFaviconVariants)) {
    payload.siteFaviconVariants = { ...form.siteFaviconVariants };
  }
  if (form.siteFooter !== baseline.siteFooter) payload.siteFooter = form.siteFooter;
  if (form.siteHead !== baseline.siteHead) payload.siteHead = form.siteHead;
  if (form.pageSize !== baseline.pageSize) payload.pageSize = form.pageSize;
  if (form.blurhashEnabled !== baseline.blurhashEnabled) {
    payload.blurhashEnabled = form.blurhashEnabled;
  }

  const baselineTimezone = baseline.timezone.trim();
  const i18nChanged =
    form.defaultLocale !== baseline.defaultLocale ||
    JSON.stringify(form.enabledLocales) !== JSON.stringify(baseline.enabledLocales) ||
    form.showUntranslatedInList !== baseline.showUntranslatedInList ||
    timezone !== baselineTimezone;
  if (i18nChanged) {
    payload.i18n = {
      defaultLocale: form.defaultLocale,
      enabledLocales: [...form.enabledLocales],
      showUntranslatedInList: form.showUntranslatedInList,
      timezone,
    };
  }

  const baselineCors = normalizeCorsOrigins(baseline.corsOriginsText);
  if (JSON.stringify(corsOrigins) !== JSON.stringify(baselineCors)) {
    payload.corsOrigins = corsOrigins;
  }

  if (JSON.stringify(form.navigation) !== JSON.stringify(baseline.navigation)) {
    payload.navigation = cloneNavigation(form.navigation);
  }
  if (JSON.stringify(form.adminMenu) !== JSON.stringify(baseline.adminMenu)) {
    payload.adminMenu = cloneAdminMenu(form.adminMenu);
  }

  const changedSections: Record<string, Record<string, unknown>> = {};
  for (const key of Object.keys(form.sections)) {
    if (JSON.stringify(form.sections[key]) !== JSON.stringify(baseline.sections[key])) {
      changedSections[key] = cloneRecord(form.sections[key] ?? {});
    }
  }
  if (Object.keys(changedSections).length > 0) {
    payload.sections = changedSections;
  }

  return payload;
}

const SECRET_FLAG_MAP: ReadonlyArray<[secretKey: string, flagKey: string]> = [
  ["clientSecret", "hasClientSecret"],
  ["s3SecretAccessKey", "hasSecretKey"],
  ["apiKey", "hasApiKey"],
  ["secret", "hasSecret"],
  ["secretKey", "hasSecretKey"],
];

export function clearSecretsInObject(obj: Record<string, unknown>): void {
  for (const [secretKey, flagKey] of SECRET_FLAG_MAP) {
    if (typeof obj[secretKey] === "string" && obj[secretKey]) {
      if (flagKey in obj) obj[flagKey] = true;
      obj[secretKey] = "";
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      clearSecretsInObject(val as Record<string, unknown>);
    }
  }
}

export function mergeSectionRecords(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out = cloneRecord(base);
  for (const [k, v] of Object.entries(patch)) {
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      out[k] &&
      typeof out[k] === "object" &&
      !Array.isArray(out[k])
    ) {
      out[k] = mergeSectionRecords(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = cloneRecord(v as Record<string, unknown>);
    } else if (Array.isArray(v)) {
      out[k] = [...v];
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function commitSettingsSecrets(form: SettingsFormState): void {
  clearSecretsInObject(form.sections);
}
