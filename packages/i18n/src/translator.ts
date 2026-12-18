import type { SupportedLocale } from "@openrin/contracts/lite";
import { en } from "./dictionaries/en.ts";
import { ja } from "./dictionaries/ja.ts";
import { type TranslationDictionary, zhCN } from "./dictionaries/zh-CN.ts";
import { zhTW } from "./dictionaries/zh-TW.ts";
import { interpolate } from "./interpolate.ts";
import { lookupRegisteredTranslation } from "./registry.ts";

export { registerTranslations, type TranslationSections } from "./registry.ts";

export const DICTIONARIES: Record<SupportedLocale, TranslationDictionary> = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  en,
  ja,
};

type Join<K, P> = K extends string ? (P extends string ? `${K}.${P}` : never) : never;

export type TranslationKey = {
  [Section in keyof TranslationDictionary]: Join<Section, keyof TranslationDictionary[Section]>;
}[keyof TranslationDictionary];

export type TranslateFn = (
  key: TranslationKey | (string & {}),
  params?: Record<string, string | number>,
) => string;

export function createTranslator(locale: SupportedLocale): TranslateFn {
  const dict = DICTIONARIES[locale] ?? zhCN;

  return (key, params) => {
    const dot = key.indexOf(".");
    if (dot <= 0) return interpolate(key, params);
    const section = key.slice(0, dot);
    const item = key.slice(dot + 1);
    const sectionObj = (dict as Record<string, Record<string, string> | undefined>)[section];
    const fallbackSection = (zhCN as Record<string, Record<string, string> | undefined>)[section];
    const template =
      sectionObj?.[item] ??
      lookupRegisteredTranslation(locale, section, item) ??
      fallbackSection?.[item] ??
      lookupRegisteredTranslation("zh-CN", section, item) ??
      lookupRegisteredTranslation("en", section, item) ??
      key;
    return interpolate(template, params);
  };
}
