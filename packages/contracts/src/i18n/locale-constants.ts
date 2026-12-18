export const SUPPORTED_LOCALES = ["zh-CN", "zh-TW", "en", "ja"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_LABELS: Record<SupportedLocale, string> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  en: "English",
  ja: "日本語",
};

export const LOCALE_URL_SEGMENTS: Record<SupportedLocale, string> = {
  "zh-CN": "zh-cn",
  "zh-TW": "zh-tw",
  en: "en",
  ja: "ja",
};

export const DEFAULT_LOCALE_TIMEZONES: Record<SupportedLocale, string> = {
  "zh-CN": "Asia/Shanghai",
  "zh-TW": "Asia/Taipei",
  ja: "Asia/Tokyo",
  en: "UTC",
};

export function isValidTimeZone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function resolveEffectiveTimeZone(
  timezone: string | undefined,
  locale: SupportedLocale,
): string {
  const trimmed = typeof timezone === "string" ? timezone.trim() : "";
  if (trimmed && isValidTimeZone(trimmed)) {
    return trimmed;
  }
  return DEFAULT_LOCALE_TIMEZONES[locale] ?? "UTC";
}

export interface I18nSettings {
  defaultLocale: SupportedLocale;
  enabledLocales: SupportedLocale[];
  showUntranslatedInList: boolean;
  timezone?: string;
}
