import type { SupportedLocale } from "@openrin/contracts/lite";
import { en, type TranslationDictionary } from "./dictionaries/en.ts";
import { ja } from "./dictionaries/ja.ts";
import { zhCN } from "./dictionaries/zh-CN.ts";
import { zhTW } from "./dictionaries/zh-TW.ts";
import type { I18nKey, I18nKeyRegistry, TranslationKey } from "./index.ts";
import { interpolate } from "./interpolate.ts";
import { lookupRegisteredTranslation } from "./registry.ts";
import type { DynamicTranslateFn, TranslateParams, TryTranslateFn } from "./types.ts";

export { registerTranslations, type TranslationSections } from "./registry.ts";
export type {
  DynamicTranslateFn,
  I18nKey,
  I18nKeyRegistry,
  TranslateParams,
  TranslationKey,
  TryTranslateFn,
};

export const DICTIONARIES: Record<SupportedLocale, TranslationDictionary> = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  en,
  ja,
};

export type TranslateFn = (key: TranslationKey, params?: TranslateParams) => string;

function resolveTranslation(
  locale: SupportedLocale,
  dict: TranslationDictionary,
  fallbackDict: TranslationDictionary | undefined,
  key: string,
  params?: TranslateParams,
): string | undefined {
  const dot = key.indexOf(".");
  if (dot <= 0) return undefined;
  const section = key.slice(0, dot);
  const item = key.slice(dot + 1);
  const sectionObj = (dict as Record<string, Record<string, string> | undefined>)[section];
  const fallbackSection = (fallbackDict as Record<string, Record<string, string> | undefined>)?.[
    section
  ];
  const template =
    sectionObj?.[item] ??
    lookupRegisteredTranslation(locale, section, item) ??
    fallbackSection?.[item] ??
    lookupRegisteredTranslation("zh-CN", section, item) ??
    lookupRegisteredTranslation("en", section, item);
  return template !== undefined ? interpolate(template, params) : undefined;
}

export function tryTranslate(
  locale: SupportedLocale,
  key: string,
  params?: TranslateParams,
): string | undefined {
  const dict = DICTIONARIES[locale] ?? zhCN;
  return resolveTranslation(locale, dict, locale === "zh-CN" ? undefined : zhCN, key, params);
}

export function createTranslator(locale: SupportedLocale): TranslateFn {
  const dict = DICTIONARIES[locale] ?? zhCN;
  const fallbackDict = locale === "zh-CN" ? undefined : zhCN;

  return (key, params) =>
    resolveTranslation(locale, dict, fallbackDict, key, params) ?? interpolate(key, params);
}
