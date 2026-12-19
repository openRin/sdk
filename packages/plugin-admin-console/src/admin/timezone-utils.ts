import { isValidTimeZone } from "@openrin/contracts";

export const FALLBACK_IANA_TIMEZONES = [
  "UTC",
  "Pacific/Honolulu",
  "America/Anchorage",
  "America/Los_Angeles",
  "America/Denver",
  "America/Phoenix",
  "America/Chicago",
  "America/New_York",
  "America/Toronto",
  "America/Vancouver",
  "America/Mexico_City",
  "America/Bogota",
  "America/Lima",
  "America/Santiago",
  "America/Sao_Paulo",
  "America/Argentina/Buenos_Aires",
  "Atlantic/Azores",
  "Atlantic/Reykjavik",
  "Europe/Dublin",
  "Europe/London",
  "Europe/Lisbon",
  "Europe/Paris",
  "Europe/Brussels",
  "Europe/Amsterdam",
  "Europe/Berlin",
  "Europe/Zurich",
  "Europe/Madrid",
  "Europe/Rome",
  "Europe/Stockholm",
  "Europe/Warsaw",
  "Europe/Athens",
  "Europe/Helsinki",
  "Europe/Istanbul",
  "Europe/Moscow",
  "Africa/Casablanca",
  "Africa/Cairo",
  "Africa/Johannesburg",
  "Africa/Lagos",
  "Africa/Nairobi",
  "Asia/Dubai",
  "Asia/Tehran",
  "Asia/Karachi",
  "Asia/Kolkata",
  "Asia/Kathmandu",
  "Asia/Dhaka",
  "Asia/Bangkok",
  "Asia/Jakarta",
  "Asia/Ho_Chi_Minh",
  "Asia/Singapore",
  "Asia/Kuala_Lumpur",
  "Asia/Manila",
  "Asia/Hong_Kong",
  "Asia/Macau",
  "Asia/Shanghai",
  "Asia/Taipei",
  "Asia/Seoul",
  "Asia/Tokyo",
  "Australia/Perth",
  "Australia/Adelaide",
  "Australia/Sydney",
  "Australia/Brisbane",
  "Pacific/Auckland",
  "Pacific/Fiji",
] as const;

export interface TimeZoneEntry {
  readonly value: string;
  readonly offset: string;
  readonly offsetNormalized: string;
  readonly searchText: string;
}

export function getBrowserTimeZone(): string {
  try {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return detected && isValidTimeZone(detected) ? detected : "";
  } catch {
    return "";
  }
}

export function normalizeOffsetLabel(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/^GMT/, "UTC");
  const match = /^(UTC)([+-])0*(\d+)(?::(\d{2}))?$/.exec(cleaned);
  if (!match) {
    return cleaned === "UTC" ? "UTC" : raw.trim();
  }
  const [, , sign, hours, mins] = match;
  const h = Number(hours);
  const m = mins ? Number(mins) : 0;
  if (h === 0 && m === 0) return "UTC";
  if (m === 0) return `UTC${sign}${h}`;
  return `UTC${sign}${h}:${mins}`;
}

export function normalizeOffsetQuery(rawQuery: string): string {
  const q = rawQuery.trim().toUpperCase().replace(/\s+/g, "");
  if (!q) return "";
  if (q === "UTC" || q === "GMT" || q === "Z") return "UTC";
  const withPrefix = q.startsWith("+") || q.startsWith("-") ? `UTC${q}` : q;
  if (!/^(UTC|GMT)[+-]\d{1,2}(?::?\d{2})?$/.test(withPrefix)) return "";
  const compactMatch = /^(UTC|GMT)([+-])(\d{1,2})(\d{2})$/.exec(withPrefix);
  const formatted = compactMatch
    ? `${compactMatch[1]}${compactMatch[2]}${compactMatch[3]}:${compactMatch[4]}`
    : withPrefix;
  return normalizeOffsetLabel(formatted);
}

export function formatUtcOffsetLabel(tz: string, referenceDate: Date = new Date()): string {
  if (tz === "UTC") return "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      timeZoneName: "shortOffset",
    }).formatToParts(referenceDate);
    const raw = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    return raw ? normalizeOffsetLabel(raw) : "";
  } catch {
    return "";
  }
}

export function getAllIanaTimeZones(extraZones: readonly string[] = []): string[] {
  let supported: string[] = [];
  try {
    const fn = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    if (typeof fn === "function") {
      supported = fn("timeZone");
    }
  } catch {
    supported = [];
  }
  const source = supported.length > 0 ? supported : [...FALLBACK_IANA_TIMEZONES];
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (tz: string) => {
    const trimmed = tz.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  for (const tz of extraZones) {
    if (tz.trim() && isValidTimeZone(tz)) add(tz);
  }
  add("UTC");
  for (const tz of source) add(tz);
  return out;
}

export function buildTimeZoneCatalog(
  zones: readonly string[],
  referenceDate: Date = new Date(),
): TimeZoneEntry[] {
  return zones.map((tz) => {
    const offset = formatUtcOffsetLabel(tz, referenceDate);
    const offsetNormalized = offset.toUpperCase();
    const humanized = tz.replace(/[_/]+/g, " ");
    return {
      value: tz,
      offset,
      offsetNormalized,
      searchText: `${tz} ${humanized} ${offset}`.toLowerCase(),
    };
  });
}

export function filterTimeZoneEntries(
  entries: readonly TimeZoneEntry[],
  rawQuery: string,
  limit = 120,
): TimeZoneEntry[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return entries.slice(0, limit);
  }
  const offsetQuery = normalizeOffsetQuery(query);
  const queryWords = query.split(/\s+/).filter(Boolean);

  const ranked: Array<{ entry: TimeZoneEntry; rank: number }> = [];
  for (const entry of entries) {
    const valueLower = entry.value.toLowerCase();
    let rank = -1;
    if (valueLower === query || (offsetQuery && entry.offsetNormalized === offsetQuery)) {
      rank = 0;
    } else if (valueLower.startsWith(query)) {
      rank = 1;
    } else if (queryWords.every((word) => entry.searchText.includes(word))) {
      const cityPart = valueLower.split("/").pop()?.replace(/_/g, " ") ?? "";
      rank = cityPart.includes(query) ? 2 : 3;
    } else if (offsetQuery && entry.offsetNormalized.startsWith(offsetQuery)) {
      rank = 4;
    }
    if (rank >= 0) {
      ranked.push({ entry, rank });
    }
  }

  ranked.sort((a, b) => a.rank - b.rank || a.entry.value.localeCompare(b.entry.value));
  return ranked.slice(0, limit).map((item) => item.entry);
}

export function resolveCanonicalTimeZone(
  rawInput: string,
  entries: readonly TimeZoneEntry[],
): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  const matched = entries.find((entry) => entry.value.toLowerCase() === lower);
  if (matched) return matched.value;
  return isValidTimeZone(trimmed) ? trimmed : null;
}
