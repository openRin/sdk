import type {
  AdminSettingsResponse,
  BuiltinNavItemDTO,
  SiteAvatarVariants,
  SiteFaviconVariants,
  SiteNavItemConfig,
  SupportedLocale,
  UpdateSiteSettingsInput,
} from "@openrin/contracts";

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
  defaultLocale: SupportedLocale;
  enabledLocales: SupportedLocale[];
  showUntranslatedInList: boolean;
  timezone: string;
  corsOriginsText: string;
  navigation: SiteNavItemConfig[] | null;
  builtinNavItems: BuiltinNavItemDTO[];
  sections: Record<string, Record<string, unknown>>;
}

export function cloneNavigation(
  items: readonly SiteNavItemConfig[] | null | undefined,
): SiteNavItemConfig[] | null {
  if (!items) return null;
  return items.map((item) => ({
    ...item,
    ...(item.labels ? { labels: { ...item.labels } } : {}),
  }));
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

function cloneRecord(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = cloneRecord(v as Record<string, unknown>);
    } else if (Array.isArray(v)) {
      out[k] = [...v];
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function ensureSettingsSection<T extends Record<string, unknown>>(
  form: SettingsFormState,
  id: string,
  defaults: T,
): T {
  const existing = form.sections[id];
  if (!existing) {
    const created = cloneRecord(defaults) as T;
    form.sections[id] = created;
    return created;
  }
  for (const [k, v] of Object.entries(defaults)) {
    if (existing[k] === undefined) {
      existing[k] =
        v && typeof v === "object" && !Array.isArray(v)
          ? cloneRecord(v as Record<string, unknown>)
          : v;
    } else if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      existing[k] &&
      typeof existing[k] === "object" &&
      !Array.isArray(existing[k])
    ) {
      const targetSub = existing[k] as Record<string, unknown>;
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        if (targetSub[sk] === undefined) targetSub[sk] = sv;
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
    defaultLocale: "zh-CN",
    enabledLocales: ["zh-CN", "en"],
    showUntranslatedInList: true,
    timezone: "",
    corsOriginsText: "",
    navigation: null,
    builtinNavItems: [],
    sections: {},
  };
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
    defaultLocale: form.defaultLocale,
    enabledLocales: form.enabledLocales,
    showUntranslatedInList: form.showUntranslatedInList,
    timezone: form.timezone,
    corsOriginsText: form.corsOriginsText,
    navigation: form.navigation,
    sections: form.sections,
  });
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
  form.defaultLocale = s.i18n.defaultLocale;
  form.enabledLocales = [...s.i18n.enabledLocales];
  form.showUntranslatedInList = s.i18n.showUntranslatedInList;
  form.timezone = s.i18n.timezone ?? "";
  form.corsOriginsText = s.corsOrigins.join("\n");
  form.navigation = cloneNavigation(s.navigation ?? null);
  form.builtinNavItems = cloneBuiltinNavItems(s.builtinNavItems);
  form.sections = cloneRecord(s.sections ?? {}) as Record<string, Record<string, unknown>>;
}

export function buildSettingsUpdatePayload(form: SettingsFormState): UpdateSiteSettingsInput {
  const corsOrigins = form.corsOriginsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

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
    i18n: {
      defaultLocale: form.defaultLocale,
      enabledLocales: form.enabledLocales,
      showUntranslatedInList: form.showUntranslatedInList,
      timezone: form.timezone.trim(),
    },
    corsOrigins,
    navigation: cloneNavigation(form.navigation),
    sections: cloneRecord(form.sections) as Record<string, Record<string, unknown>>,
  };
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
