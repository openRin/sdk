import type { AdminTranslateFn } from "@openrin/admin-runtime";
import type {
  ResourceActionSpec,
  ResourceColumnSpec,
  ResourceFilterSpec,
  ResourceUiManifest,
} from "@openrin/edge-core/resources";
import type { PluginConfigField } from "@openrin/plugin-kernel/schema";

export type LocalizedStringMap = Readonly<Record<string, string>>;
export type ValueLabelMap = Readonly<Record<string, string | LocalizedStringMap>>;

export type ExtendedColumnSpec = ResourceColumnSpec & {
  readonly i18n?: LocalizedStringMap;
  readonly role?: "title" | "subtitle" | "badge" | "meta";
  readonly suffix?: string;
  readonly badgeLabels?: ValueLabelMap;
  readonly valueLabels?: ValueLabelMap;
};

export type ExtendedFilterSpec = Omit<ResourceFilterSpec, "options"> & {
  readonly i18n?: LocalizedStringMap;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly i18n?: LocalizedStringMap;
  }>;
};

export type ExtendedActionSpec = Omit<ResourceActionSpec, "handler"> & {
  readonly i18n?: LocalizedStringMap;
  readonly confirmI18n?: LocalizedStringMap;
};

export type ExtendedManifest = ResourceUiManifest & {
  readonly i18n?: LocalizedStringMap;
};

export type LeafField = Exclude<PluginConfigField, { type: "group" }>;

export function pickLocalizedText(
  fallback: string,
  i18n: LocalizedStringMap | undefined,
  locale: string,
): string {
  if (!i18n) return fallback;
  const exact = i18n[locale];
  if (exact !== undefined && exact !== "") return exact;

  const entries = Object.entries(i18n);
  const lower = locale.toLowerCase();
  for (const [key, value] of entries) {
    if (key.toLowerCase() === lower && value !== "") return value;
  }

  const base = lower.split(/[-_]/)[0];
  if (base) {
    for (const [key, value] of entries) {
      if (key.toLowerCase() === base && value !== "") return value;
    }
    for (const [key, value] of entries) {
      if (key.toLowerCase().split(/[-_]/)[0] === base && value !== "") return value;
    }
  }

  for (const [key, value] of entries) {
    const kl = key.toLowerCase();
    if ((kl === "en" || kl.startsWith("en-") || kl.startsWith("en_")) && value !== "") {
      return value;
    }
  }

  return fallback;
}

function resolveValueLabel(
  labels: ValueLabelMap | undefined,
  key: string,
  locale: string,
): string | undefined {
  const entry = labels?.[key];
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    return pickLocalizedText(key, entry, locale);
  }
  return undefined;
}

export function flattenLeafFields(
  fields: readonly PluginConfigField[],
  out: LeafField[] = [],
): LeafField[] {
  for (const f of fields) {
    if (f.type === "group") flattenLeafFields(f.fields, out);
    else out.push(f);
  }
  return out;
}

export function inferColumnRole(
  col: ExtendedColumnSpec,
  idx: number,
): "title" | "subtitle" | "badge" | "meta" {
  if (col.role) return col.role;
  if (col.type === "badge" || col.type === "boolean") return "badge";
  if (col.type === "url") return "subtitle";
  if (idx === 0) return "title";
  return "meta";
}

export function formatResourceBadgeValue(
  col: ExtendedColumnSpec,
  raw: unknown,
  locale: string,
  t: AdminTranslateFn,
): string {
  if (col.type === "boolean") {
    return raw ? t("adminResource.yes") : t("adminResource.no");
  }
  const key = String(raw ?? "");
  return (
    resolveValueLabel(col.badgeLabels, key, locale) ??
    resolveValueLabel(col.valueLabels, key, locale) ??
    key
  );
}

export function formatResourceMetaValue(
  col: ExtendedColumnSpec,
  raw: unknown,
  locale: string,
): string {
  if (raw === null || raw === undefined || raw === "") return "—";
  if (col.type === "date") {
    const d = new Date(String(raw));
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleString(locale);
    }
  }
  const str = String(raw);
  const mapped =
    resolveValueLabel(col.valueLabels, str, locale) ??
    resolveValueLabel(col.badgeLabels, str, locale) ??
    str;
  return col.suffix ? `${mapped}${col.suffix}` : mapped;
}
