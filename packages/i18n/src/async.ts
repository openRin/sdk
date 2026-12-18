import type { SupportedLocale } from "@openrin/contracts/lite";
import type { TranslationDictionary } from "./dictionaries/en.ts";
import type { I18nKey, I18nKeyRegistry, TranslationKey } from "./index.ts";
import { interpolate } from "./interpolate.ts";
import { lookupRegisteredTranslation } from "./registry.ts";
import type { TranslateFn } from "./translator.ts";
import type { DynamicTranslateFn, TranslateParams, TryTranslateFn } from "./types.ts";

export { registerTranslations, type TranslationSections } from "./registry.ts";
export type {
  DynamicTranslateFn,
  I18nKey,
  I18nKeyRegistry,
  TranslateFn,
  TranslateParams,
  TranslationKey,
  TryTranslateFn,
};

const loadedDicts = new Map<SupportedLocale, TranslationDictionary>();

async function loadDictionary(locale: SupportedLocale): Promise<TranslationDictionary> {
  const cached = loadedDicts.get(locale);
  if (cached) {
    return cached;
  }

  let dict: TranslationDictionary;
  switch (locale) {
    case "zh-TW":
      dict = (await import("./dictionaries/zh-TW.ts")).zhTW;
      break;
    case "en":
      dict = (await import("./dictionaries/en.ts")).en;
      break;
    case "ja":
      dict = (await import("./dictionaries/ja.ts")).ja;
      break;
    default:
      dict = (await import("./dictionaries/zh-CN.ts")).zhCN;
      break;
  }

  loadedDicts.set(locale, dict);
  return dict;
}

export async function loadTryTranslator(locale: SupportedLocale): Promise<TryTranslateFn> {
  const dict = await loadDictionary(locale);

  return (key, params) => {
    const dot = key.indexOf(".");
    if (dot <= 0) return undefined;
    const section = key.slice(0, dot);
    const item = key.slice(dot + 1);
    const sectionObj = (dict as Record<string, Record<string, string> | undefined>)[section];
    const template =
      sectionObj?.[item] ??
      lookupRegisteredTranslation(locale, section, item) ??
      lookupRegisteredTranslation("zh-CN", section, item) ??
      lookupRegisteredTranslation("en", section, item);
    return template !== undefined ? interpolate(template, params) : undefined;
  };
}

export async function loadTranslator(locale: SupportedLocale): Promise<TranslateFn> {
  const tryT = await loadTryTranslator(locale);
  return (key, params) => tryT(key, params) ?? interpolate(key, params);
}
