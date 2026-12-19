import type { InferOutput, UpdateSiteSettingsSchema } from "@openrin/contracts";
import { SETTING_KEYS, type SiteSettingBatchEntry } from "@openrin/core";
import type { PreserveSecretEntry } from "@openrin/plugin-kernel/server";
import { safeJsonParse } from "../infra/utils.ts";

const UNSET = Symbol("unset");

function jsonValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, idx) => jsonValuesEqual(item, b[idx]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const aRec = a as Record<string, unknown>;
    const bRec = b as Record<string, unknown>;
    const aKeys = Object.keys(aRec);
    if (aKeys.length !== Object.keys(bRec).length) return false;
    return aKeys.every((k) => Object.hasOwn(bRec, k) && jsonValuesEqual(aRec[k], bRec[k]));
  }
  return false;
}

function isStoredJsonUnchanged(prevRaw: string | undefined, nextValue: unknown): boolean {
  if (prevRaw === undefined) return false;
  const nextRaw = JSON.stringify(nextValue);
  if (prevRaw === nextRaw) return true;
  const prevParsed = safeJsonParse<unknown>(prevRaw, UNSET);
  const nextParsed = safeJsonParse<unknown>(nextRaw, UNSET);
  return prevParsed !== UNSET && nextParsed !== UNSET && jsonValuesEqual(prevParsed, nextParsed);
}

function isPreserveSecretUnchanged(
  prevRaw: string | undefined,
  entry: PreserveSecretEntry,
): boolean {
  if (prevRaw === undefined) return false;
  const prevParsed = safeJsonParse<unknown>(prevRaw, UNSET);
  if (!prevParsed || typeof prevParsed !== "object" || Array.isArray(prevParsed)) return false;
  const prevObj = prevParsed as Record<string, unknown>;
  const nextObj = {
    ...(entry.value as Record<string, unknown>),
    [entry.secretField]: prevObj[entry.secretField] ?? "",
  };
  return isStoredJsonUnchanged(prevRaw, nextObj);
}

const TOP_LEVEL_SETTING_KEYS = [
  ["siteName", SETTING_KEYS.SITE_NAME],
  ["siteDescription", SETTING_KEYS.SITE_DESCRIPTION],
  ["siteAvatar", SETTING_KEYS.SITE_AVATAR],
  ["siteAvatarVariants", SETTING_KEYS.SITE_AVATAR_VARIANTS],
  ["siteFavicon", SETTING_KEYS.SITE_FAVICON],
  ["siteFaviconVariants", SETTING_KEYS.SITE_FAVICON_VARIANTS],
  ["siteFooter", SETTING_KEYS.SITE_FOOTER],
  ["siteHead", SETTING_KEYS.SITE_HEAD],
  ["pageSize", SETTING_KEYS.SITE_PAGE_SIZE],
  ["blurhashEnabled", SETTING_KEYS.SITE_BLURHASH_ENABLED],
  ["i18n", SETTING_KEYS.I18N_CONFIG],
  ["corsOrigins", SETTING_KEYS.ADMIN_CORS_ORIGINS],
  ["navigation", SETTING_KEYS.SITE_NAVIGATION],
] as const;

export function buildChangedSettingsDiff(params: {
  input: InferOutput<typeof UpdateSiteSettingsSchema>;
  updates: readonly SiteSettingBatchEntry[];
  preserveSecrets: readonly PreserveSecretEntry[];
  sectionKeys: ReadonlyMap<string, readonly string[]>;
  prevByKey: ReadonlyMap<string, string>;
}): {
  changedInput: InferOutput<typeof UpdateSiteSettingsSchema>;
  hasPublicChanges: boolean;
} {
  const { input, updates, preserveSecrets, sectionKeys, prevByKey } = params;
  const changedKeys = new Set<string>();
  let hasPublicChanges = false;
  for (const entry of updates) {
    if (!isStoredJsonUnchanged(prevByKey.get(entry.key), entry.value)) {
      changedKeys.add(entry.key);
      if (entry.isPublic) hasPublicChanges = true;
    }
  }
  for (const entry of preserveSecrets) {
    if (!isPreserveSecretUnchanged(prevByKey.get(entry.key), entry)) changedKeys.add(entry.key);
  }

  const changed: Record<string, unknown> = {};
  for (const [field, key] of TOP_LEVEL_SETTING_KEYS) {
    if (input[field] !== undefined && changedKeys.has(key)) {
      changed[field] = input[field];
    }
  }
  if (input.sections) {
    const changedSections: Record<string, Record<string, unknown>> = {};
    for (const [secId, secInput] of Object.entries(input.sections)) {
      const keys = sectionKeys.get(secId) ?? [];
      if (keys.some((k) => changedKeys.has(k))) changedSections[secId] = secInput;
    }
    if (Object.keys(changedSections).length > 0) changed.sections = changedSections;
  }
  return {
    changedInput: changed as InferOutput<typeof UpdateSiteSettingsSchema>,
    hasPublicChanges,
  };
}

export function buildChangedSettingsInput(params: {
  input: InferOutput<typeof UpdateSiteSettingsSchema>;
  updates: readonly SiteSettingBatchEntry[];
  preserveSecrets: readonly PreserveSecretEntry[];
  sectionKeys: ReadonlyMap<string, readonly string[]>;
  prevByKey: ReadonlyMap<string, string>;
}): InferOutput<typeof UpdateSiteSettingsSchema> {
  return buildChangedSettingsDiff(params).changedInput;
}
