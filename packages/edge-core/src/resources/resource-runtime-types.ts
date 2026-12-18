import type { RequiredLocaleMap } from "@openrin/contracts";
import type { PluginConfigSchema, StrictPluginConfigSchema } from "@openrin/plugin-kernel/schema";
import type { EdgeD1Driver } from "../drivers/d1-driver.ts";
import type { D1ResourceSourceConfig } from "./resource-d1.ts";

export type ResourceLocalizedMap = Readonly<Partial<Record<string, string>>>;
export type StrictResourceLocalizedMap = RequiredLocaleMap<string>;

export interface ResourceListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly q?: string;
  readonly sort?: string;
  readonly dir?: "asc" | "desc";
  readonly filters: Record<string, string>;
}

export interface ResourceColumnSpec {
  readonly key: string;
  readonly label: string;
  readonly i18n?: ResourceLocalizedMap;
  readonly type?: "text" | "badge" | "date" | "boolean" | "url" | "number";
  readonly role?: "title" | "subtitle" | "badge" | "meta";
  readonly suffix?: string;
  readonly badgeTones?: Record<string, "success" | "warning" | "danger" | "muted" | "accent">;
  readonly badgeLabels?: Readonly<Record<string, string | ResourceLocalizedMap>>;
  readonly valueLabels?: Readonly<Record<string, string | ResourceLocalizedMap>>;
  readonly sortable?: boolean;
  readonly searchable?: boolean;
  readonly width?: string;
}

export interface ResourceFilterSpec {
  readonly key: string;
  readonly label: string;
  readonly i18n?: ResourceLocalizedMap;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly i18n?: ResourceLocalizedMap;
    readonly unlocalized?: boolean;
  }>;
}

export interface ResourceActionSpec {
  readonly id: string;
  readonly label: string;
  readonly i18n?: ResourceLocalizedMap;
  readonly scope: "row" | "batch" | "both";
  readonly tone?: "default" | "danger";
  readonly confirm?: string;
  readonly confirmI18n?: ResourceLocalizedMap;
  readonly maxBatchIds?: number;
  readonly handler: (ctx: {
    ids: readonly string[];
    db: EdgeD1Driver;
  }) => Promise<{ updated?: number; message?: string } | undefined>;
  readonly invalidateTags?: readonly string[] | ((ids: readonly string[]) => readonly string[]);
}

export type ResourceSourceSpec<TRow extends Record<string, unknown> = Record<string, unknown>> =
  | D1ResourceSourceConfig
  | {
      readonly kind: "adapter";
      readonly list: (q: ResourceListQuery) => Promise<{ items: TRow[]; total: number }>;
      readonly get?: (id: string) => Promise<TRow | null>;
      readonly create?: (data: Record<string, unknown>) => Promise<TRow>;
      readonly update?: (id: string, data: Record<string, unknown>) => Promise<TRow | null>;
      readonly remove?: (id: string) => Promise<boolean | undefined>;
    };

export interface AdminResourceSpec<TRow extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string;
  readonly label: string;
  readonly i18n?: ResourceLocalizedMap;
  readonly icon?: string;
  readonly navOrder?: number;
  readonly permission: string;
  readonly source: ResourceSourceSpec<TRow>;
  readonly columns: readonly ResourceColumnSpec[];
  readonly filters?: readonly ResourceFilterSpec[];
  readonly form?: {
    readonly create?: boolean;
    readonly edit?: boolean;
    readonly delete?: boolean;
    readonly fields: PluginConfigSchema;
  };
  readonly actions?: readonly ResourceActionSpec[];
  readonly invalidateTags?: readonly string[] | ((row: Partial<TRow>) => readonly string[]);
}

export interface StrictResourceColumnSpec extends Omit<ResourceColumnSpec, "i18n"> {
  readonly i18n: StrictResourceLocalizedMap;
}

export type StrictResourceFilterOption =
  | {
      readonly label: string;
      readonly value: string;
      readonly i18n: StrictResourceLocalizedMap;
      readonly unlocalized?: false;
    }
  | {
      readonly label: string;
      readonly value: string;
      readonly unlocalized: true;
      readonly i18n?: ResourceLocalizedMap;
    };

export interface StrictResourceFilterSpec {
  readonly key: string;
  readonly label: string;
  readonly i18n: StrictResourceLocalizedMap;
  readonly options: readonly StrictResourceFilterOption[];
}

export interface StrictResourceActionSpec extends Omit<ResourceActionSpec, "i18n"> {
  readonly i18n: StrictResourceLocalizedMap;
}

export interface StrictAdminResourceSpec<
  TRow extends Record<string, unknown> = Record<string, unknown>,
> extends Omit<AdminResourceSpec<TRow>, "i18n" | "columns" | "filters" | "form" | "actions"> {
  readonly i18n: StrictResourceLocalizedMap;
  readonly columns: readonly StrictResourceColumnSpec[];
  readonly filters?: readonly StrictResourceFilterSpec[];
  readonly form?: {
    readonly create?: boolean;
    readonly edit?: boolean;
    readonly delete?: boolean;
    readonly fields: StrictPluginConfigSchema;
  };
  readonly actions?: readonly StrictResourceActionSpec[];
}

export function defineAdminResource<TRow extends Record<string, unknown> = Record<string, unknown>>(
  spec: StrictAdminResourceSpec<TRow>,
): AdminResourceSpec<TRow> {
  return spec as AdminResourceSpec<TRow>;
}

export interface ResourceUiManifest {
  readonly pluginId: string;
  readonly id: string;
  readonly label: string;
  readonly i18n?: ResourceLocalizedMap;
  readonly icon?: string;
  readonly navOrder: number;
  readonly permission: string;
  readonly primaryKey: string;
  readonly columns: readonly ResourceColumnSpec[];
  readonly filters: readonly ResourceFilterSpec[];
  readonly form?: {
    readonly create: boolean;
    readonly edit: boolean;
    readonly delete: boolean;
    readonly fields: unknown[];
  };
  readonly actions: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly i18n?: ResourceLocalizedMap;
    readonly scope: "row" | "batch" | "both";
    readonly tone?: "default" | "danger";
    readonly confirm?: string;
    readonly confirmI18n?: ResourceLocalizedMap;
  }>;
}

export interface RegisteredResource {
  readonly pluginId: string;
  readonly spec: AdminResourceSpec<Record<string, unknown>>;
  readonly allowedSelectCols: readonly string[];
  readonly searchableCols: readonly string[];
  readonly allowedFilterCols: ReadonlySet<string>;
  readonly allowedWriteCols: ReadonlySet<string>;
  readonly actionsById: ReadonlyMap<string, ResourceActionSpec>;
}

export function collectFormKeys(fields: PluginConfigSchema): Set<string> {
  const keys = new Set<string>();
  for (const field of fields) {
    if (field.type === "group") {
      for (const child of collectFormKeys(field.fields)) keys.add(child);
    } else {
      keys.add(field.key);
    }
  }
  return keys;
}

export function parseResourceListQuery(
  query: (name: string) => string | undefined,
  filterSpecs: readonly ResourceFilterSpec[] = [],
): ResourceListQuery {
  const page = Math.max(1, Number(query("page") ?? "1") || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query("pageSize") ?? "20") || 20));
  const q = query("q")?.trim() || undefined;
  const sort = query("sort")?.trim() || undefined;
  const dirParam = query("dir");
  const dir = dirParam === "asc" || dirParam === "desc" ? dirParam : undefined;
  const filters: Record<string, string> = {};
  for (const f of filterSpecs) {
    const val = query(`filter[${f.key}]`) ?? query(f.key);
    if (val !== undefined && val !== "") filters[f.key] = val;
  }
  return { page, pageSize, q, sort, dir, filters };
}

export const DEFAULT_MAX_BATCH_IDS = 200;

export function parseActionIds(
  rawIds: unknown,
  maxBatchIds = DEFAULT_MAX_BATCH_IDS,
): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!Array.isArray(rawIds)) return { ok: false, error: "No ids provided" };
  const limit = Math.max(1, Math.floor(maxBatchIds));
  if (rawIds.length > Math.max(limit * 4, 1000)) {
    return { ok: false, error: `Too many ids: maximum ${limit} allowed per request` };
  }
  const seen = new Set<string>();
  for (const raw of rawIds) {
    const id = String(raw ?? "").trim();
    if (!id) continue;
    seen.add(id);
    if (seen.size > limit) {
      return { ok: false, error: `Too many ids: maximum ${limit} allowed per request` };
    }
  }
  if (seen.size === 0) return { ok: false, error: "No ids provided" };
  return { ok: true, ids: [...seen] };
}

export function filterAllowedBody(
  rawBody: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const filtered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawBody)) {
    if (allowedKeys.has(k)) filtered[k] = v;
  }
  return filtered;
}
