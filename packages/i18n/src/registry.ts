import type { SupportedLocale } from "@openrin/contracts/lite";

export type TranslationSections = Record<string, Record<string, string>>;

const customTranslations = new Map<SupportedLocale, Map<string, Record<string, string>>>();
const customServerErrors = new Map<SupportedLocale, Record<string, string>>();

export function registerTranslations(locale: SupportedLocale, sections: TranslationSections): void {
  let localeMap = customTranslations.get(locale);
  if (!localeMap) {
    localeMap = new Map();
    customTranslations.set(locale, localeMap);
  }
  for (const [section, entries] of Object.entries(sections)) {
    const existing = localeMap.get(section);
    localeMap.set(section, existing ? { ...existing, ...entries } : { ...entries });
  }
}

export function lookupRegisteredTranslation(
  locale: SupportedLocale,
  section: string,
  item: string,
): string | undefined {
  return customTranslations.get(locale)?.get(section)?.[item];
}

export function registerServerErrors(
  locale: SupportedLocale,
  messages: Record<string, string>,
): void {
  const existing = customServerErrors.get(locale);
  customServerErrors.set(locale, existing ? { ...existing, ...messages } : { ...messages });
}

export function isRegisteredServerErrorKey(key: string): boolean {
  for (const dict of customServerErrors.values()) {
    if (Object.hasOwn(dict, key)) return true;
  }
  return false;
}

export function lookupRegisteredServerError(
  locale: SupportedLocale,
  key: string,
): string | undefined {
  return customServerErrors.get(locale)?.[key] ?? customServerErrors.get("en")?.[key];
}
