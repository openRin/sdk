import type { SupportedLocale } from "@openrin/contracts/lite";
import type { en_public } from "./dictionaries/en/public.ts";
import type { I18nKey, I18nKeyRegistry, TranslationKey } from "./index.ts";
import { interpolate } from "./interpolate.ts";
import { lookupRegisteredTranslation } from "./registry.ts";
import type { TranslateFn } from "./translator.ts";
import type {
  DictionaryShape,
  DynamicTranslateFn,
  TranslateParams,
  TryTranslateFn,
} from "./types.ts";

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

export type PublicTranslationDictionary = DictionaryShape<typeof en_public>;

const loadedPublicDicts = new Map<SupportedLocale, PublicTranslationDictionary>();
const loadedPublicTranslators = new Map<SupportedLocale, TranslateFn>();

export function getCachedPublicTranslator(locale: SupportedLocale): TranslateFn | undefined {
  return loadedPublicTranslators.get(locale);
}

async function loadPublicDictionary(locale: SupportedLocale): Promise<PublicTranslationDictionary> {
  const cached = loadedPublicDicts.get(locale);
  if (cached) {
    return cached;
  }

  let dict: PublicTranslationDictionary;
  switch (locale) {
    case "zh-TW":
      dict = (await import("./dictionaries/zh-TW/public.ts")).zh_TW_public;
      break;
    case "en":
      dict = (await import("./dictionaries/en/public.ts")).en_public;
      break;
    case "ja":
      dict = (await import("./dictionaries/ja/public.ts")).ja_public;
      break;
    default:
      dict = (await import("./dictionaries/zh-CN/public.ts")).zh_CN_public;
      break;
  }

  loadedPublicDicts.set(locale, dict);
  return dict;
}

export async function loadPublicTranslator(locale: SupportedLocale): Promise<TranslateFn> {
  const cached = loadedPublicTranslators.get(locale);
  if (cached) {
    return cached;
  }
  const dict = await loadPublicDictionary(locale);
  const translator: TranslateFn = (key, params) => {
    const dot = key.indexOf(".");
    if (dot <= 0) return interpolate(key, params);
    const section = key.slice(0, dot);
    const item = key.slice(dot + 1);
    const sectionObj = (dict as Record<string, Record<string, string> | undefined>)[section];
    const template =
      sectionObj?.[item] ??
      lookupRegisteredTranslation(locale, section, item) ??
      lookupRegisteredTranslation("zh-CN", section, item) ??
      lookupRegisteredTranslation("en", section, item) ??
      key;
    return interpolate(template, params);
  };
  loadedPublicTranslators.set(locale, translator);
  return translator;
}
