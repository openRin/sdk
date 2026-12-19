import type { SupportedLocale } from "@openrin/contracts";
import type { AssertExactFlatKeys } from "@openrin/i18n";
import type { ADMIN_EXT_EN, AdminExtKey } from "../i18n/dictionaries/en.ts";
import type { ADMIN_EXT_JA } from "../i18n/dictionaries/ja.ts";
import type { ADMIN_EXT_ZH_CN } from "../i18n/dictionaries/zh-CN.ts";
import type { ADMIN_EXT_ZH_TW } from "../i18n/dictionaries/zh-TW.ts";

export type { AdminExtKey };

type _AssertZhCN = AssertExactFlatKeys<typeof ADMIN_EXT_EN, typeof ADMIN_EXT_ZH_CN>;
type _AssertZhTW = AssertExactFlatKeys<typeof ADMIN_EXT_EN, typeof ADMIN_EXT_ZH_TW>;
type _AssertJa = AssertExactFlatKeys<typeof ADMIN_EXT_EN, typeof ADMIN_EXT_JA>;

type ExtDict = Readonly<Record<string, string | undefined>>;

const loadedExtDicts = new Map<SupportedLocale, ExtDict>();
const pendingExtLoads = new Map<SupportedLocale, Promise<boolean>>();

async function importAdminExtLocale(locale: SupportedLocale): Promise<ExtDict> {
  switch (locale) {
    case "zh-CN":
      return (await import("../i18n/dictionaries/zh-CN.ts")).ADMIN_EXT_ZH_CN;
    case "zh-TW":
      return (await import("../i18n/dictionaries/zh-TW.ts")).ADMIN_EXT_ZH_TW;
    case "ja":
      return (await import("../i18n/dictionaries/ja.ts")).ADMIN_EXT_JA;
    default:
      return (await import("../i18n/dictionaries/en.ts")).ADMIN_EXT_EN;
  }
}

export function isAdminExtLocaleLoaded(locale: SupportedLocale): boolean {
  return loadedExtDicts.has(locale);
}

/**
 * Lazily loads the admin-runtime extension dictionary for `locale`.
 * Resolves to `true` if the locale was newly loaded, `false` if already cached.
 */
export async function ensureAdminExtLocaleLoaded(locale: SupportedLocale): Promise<boolean> {
  if (loadedExtDicts.has(locale)) return false;
  let pending = pendingExtLoads.get(locale);
  if (!pending) {
    pending = importAdminExtLocale(locale)
      .then((dict) => {
        loadedExtDicts.set(locale, dict);
        return true;
      })
      .finally(() => {
        pendingExtLoads.delete(locale);
      });
    pendingExtLoads.set(locale, pending);
  }
  return pending;
}

export function lookupAdminExtMessage(locale: SupportedLocale, key: string): string | undefined {
  const dict = loadedExtDicts.get(locale);
  return dict?.[key];
}
