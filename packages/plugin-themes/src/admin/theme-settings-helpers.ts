import type { ThemeMetadata, ThemeSettingField, ThemeSettingValues } from "@openrin/contracts";

export type LocalizedFieldI18nEntry = {
  readonly label?: string;
  readonly description?: string;
};
export type LocalizedFieldI18nMap = Readonly<Partial<Record<string, LocalizedFieldI18nEntry>>>;
export type LocalizedOptionI18nMap = Readonly<
  Partial<Record<string, string | { readonly label?: string }>>
>;

export type ExtendedThemeSettingOption = {
  readonly label: string;
  readonly value: string;
  readonly i18n?: LocalizedOptionI18nMap;
};

export type ExtendedThemeSettingField = ThemeSettingField & {
  readonly i18n?: LocalizedFieldI18nMap;
  readonly options?: readonly ExtendedThemeSettingOption[];
};

export function pickLocalizedText<T>(
  map: Readonly<Partial<Record<string, T>>> | undefined,
  locale: string,
  extract: (entry: T) => string | undefined,
): string | undefined {
  if (!map) return undefined;
  const entries = Object.entries(map);
  const read = (entry: T | undefined): string | undefined => {
    if (entry === undefined) return undefined;
    const val = extract(entry)?.trim();
    return val || undefined;
  };

  const trimmed = locale.trim();
  if (trimmed) {
    const exact = read(map[trimmed]);
    if (exact) return exact;

    const lower = trimmed.toLowerCase();
    const ci = entries.find(([key]) => key.toLowerCase() === lower);
    const ciVal = read(ci?.[1]);
    if (ciVal) return ciVal;

    const baseLang = lower.split("-")[0] ?? lower;
    const base = read(map[baseLang]);
    if (base) return base;

    const baseCi = entries.find(([key]) => key.toLowerCase() === baseLang);
    const baseCiVal = read(baseCi?.[1]);
    if (baseCiVal) return baseCiVal;

    const prefix = entries.find(([key]) => key.toLowerCase().startsWith(`${baseLang}-`));
    const prefixVal = read(prefix?.[1]);
    if (prefixVal) return prefixVal;
  }

  const en = read(map.en);
  if (en) return en;

  const enCi = entries.find(
    ([key]) => key.toLowerCase() === "en" || key.toLowerCase().startsWith("en-"),
  );
  return read(enCi?.[1]);
}

export function safeHexColor(value: unknown, fallback: string): string {
  const text = String(value ?? "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(text) ? text : fallback;
}

export function buildThemeDefaults(
  theme: ThemeMetadata,
  existing?: ThemeSettingValues,
): ThemeSettingValues {
  const next: ThemeSettingValues = {};
  for (const field of theme.settingsSchema) {
    const val = existing?.[field.key];
    next[field.key] = val !== undefined ? val : field.defaultValue;
  }
  return next;
}

export function serializeThemeSettings(values: ThemeSettingValues): string {
  const sortedKeys = Object.keys(values).sort();
  const normalized: Record<string, string | number | boolean> = {};
  for (const key of sortedKeys) {
    normalized[key] = values[key]!;
  }
  return JSON.stringify(normalized);
}
