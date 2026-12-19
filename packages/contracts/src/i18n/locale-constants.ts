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

const SQLITE_UTC_TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;
const DATE_TIME_FORMATTER_CACHE_MAX = 32;
const dateTimeFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateTimeFormatter(
  timeZone: string | undefined,
  withSeconds: boolean,
): Intl.DateTimeFormat {
  const requested = typeof timeZone === "string" ? timeZone.trim() : "";
  const tz = requested || "UTC";
  const key = `${tz}|${withSeconds ? "s" : "m"}`;
  const existing = dateTimeFormatterCache.get(key);
  if (existing) {
    dateTimeFormatterCache.delete(key);
    dateTimeFormatterCache.set(key, existing);
    return existing;
  }
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      ...(withSeconds ? { second: "2-digit" } : {}),
      hour12: false,
    });
  } catch {
    if (tz !== "UTC") {
      return getDateTimeFormatter("UTC", withSeconds);
    }
    throw new Error("Unable to initialize UTC Intl.DateTimeFormat");
  }
  if (dateTimeFormatterCache.size >= DATE_TIME_FORMATTER_CACHE_MAX) {
    const oldest = dateTimeFormatterCache.keys().next().value;
    if (oldest !== undefined) dateTimeFormatterCache.delete(oldest);
  }
  dateTimeFormatterCache.set(key, formatter);
  return formatter;
}

function parseTimestampToDate(iso: string): Date | null {
  const trimmed = iso.trim();
  if (!trimmed) return null;
  const sqliteMatch = SQLITE_UTC_TIMESTAMP_RE.exec(trimmed);
  const normalized = sqliteMatch ? `${sqliteMatch[1]}T${sqliteMatch[2]}Z` : trimmed;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDateParts(
  date: Date,
  timeZone: string | undefined,
  withSeconds: boolean,
): { year: string; month: string; day: string; hour: string; minute: string; second: string } {
  const parts = getDateTimeFormatter(timeZone, withSeconds).formatToParts(date);
  let year = "";
  let month = "";
  let day = "";
  let hour = "";
  let minute = "";
  let second = "00";
  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = part.value;
        break;
      case "month":
        month = part.value;
        break;
      case "day":
        day = part.value;
        break;
      case "hour":
        hour = part.value === "24" ? "00" : part.value;
        break;
      case "minute":
        minute = part.value;
        break;
      case "second":
        second = part.value;
        break;
    }
  }
  return { year, month, day, hour, minute, second };
}

export function formatDateTimeInTimeZone(
  iso: string | null | undefined,
  timeZone?: string,
  options?: { seconds?: boolean },
): string {
  if (!iso) return "";
  const date = parseTimestampToDate(iso);
  if (!date) return iso.trim();
  const withSeconds = Boolean(options?.seconds);
  const { year, month, day, hour, minute, second } = formatDateParts(date, timeZone, withSeconds);
  const base = `${year}-${month}-${day} ${hour}:${minute}`;
  return withSeconds ? `${base}:${second}` : base;
}

export function formatDateInTimeZone(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return "";
  const date = parseTimestampToDate(iso);
  if (!date) return iso.trim();
  const { year, month, day } = formatDateParts(date, timeZone, false);
  return `${year}-${month}-${day}`;
}

export interface I18nSettings {
  defaultLocale: SupportedLocale;
  enabledLocales: SupportedLocale[];
  showUntranslatedInList: boolean;
  timezone?: string;
}
