import {
  findTableProvenanceRule,
  isRegisteredIgnoredTable,
  isRegisteredStructuralSetting,
} from "./input-provenance-registry.ts";
import {
  countPlaceholders,
  parseSqlDml,
  readWhereEqualityValue,
  resolveBoundOrLiteral,
  stripSqlCommentsAndLiterals,
} from "./input-provenance-sql.ts";

export interface WriteProvenanceSnapshot {
  mutatedTags: string[];
  structuralTables: string[];
}

export interface WriteProvenanceTracker {
  mutatedTags: Set<string>;
  structuralTables: Set<string>;
  /** Set by `admin-settings.ts` after emitting exact field-level diffs so raw `site_settings` INSERTs stay fine-grained. */
  settingsDiffRecorded?: boolean;
}

export const GLOBAL_STRUCTURAL_SETTINGS = new Set([
  "i18n.config",
  "modules.states",
  "theme.active",
  "site.i18n",
]);
export const IGNORED_SETTING_KEYS = new Set(["cache.epoch", "tasks.retention"]);
export const SITE_PUBLIC_FIELD_MAP: Record<string, string> = {
  "site.name": "siteName",
  "site.description": "siteDescription",
  "site.avatar": "siteAvatar",
  "site.avatar_variants": "siteAvatarVariants",
  "site.favicon": "siteFavicon",
  "site.favicon_variants": "siteFaviconVariants",
  "site.footer": "siteFooter",
  "site.head": "siteHead",
  "site.page_size": "pageSize",
  "site.blurhash_enabled": "blurhashEnabled",
  "site.navigation": "navigation",
  "site.initialized": "initialized",
  "i18n.config": "i18n",
  "modules.states": "modules",
  "theme.active": "theme",
};

// NOTE: `sessions`, `api_tokens`, and `oauth_accounts` must NOT be added here because
// `packages/web-host/src/handlers/api.ts` (`touchesAuthTables`) relies on their write
// provenance tags to invalidate auth & MCP PAT caches immediately on mutation.
// They are excluded from public page invalidation via `DROPPED_PAGE_DEP_TAGS` and
// `PRIVATE_FALLBACK_TAG_PREFIXES` in `page-input-deps.ts`.
const IGNORED_WRITE_TABLES = new Set([
  "background_jobs",
  "page_input_deps",
  "d1_migrations",
  "plugin_tables",
  "site_assets",
]);

export function isGlobalStructuralSetting(key: string): boolean {
  return (
    GLOBAL_STRUCTURAL_SETTINGS.has(key) ||
    key.startsWith("theme.settings.") ||
    isRegisteredStructuralSetting(key)
  );
}

export function isIgnoredProvenanceTable(table: string): boolean {
  return (
    IGNORED_WRITE_TABLES.has(table) || table.startsWith("audit_") || isRegisteredIgnoredTable(table)
  );
}

function parsePositiveId(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function readInsertValue(
  insertColumns: readonly string[],
  insertValues: readonly string[],
  colName: string,
  params: readonly unknown[],
  stringLiterals: readonly string[],
  placeholderOffset = 0,
): unknown {
  const idx = insertColumns.indexOf(colName);
  if (idx < 0 || idx >= insertValues.length) return undefined;
  return resolveBoundOrLiteral(
    insertValues[idx]!,
    placeholderOffset + countPlaceholders(insertValues.slice(0, idx).join(",")),
    params,
    stringLiterals,
  );
}

function recordSiteSettingMutation(
  keyVal: string,
  isPublicVal: unknown,
  rawJsonVal: unknown,
  tracker: WriteProvenanceTracker,
): void {
  if (IGNORED_SETTING_KEYS.has(keyVal)) return;
  const siteField = SITE_PUBLIC_FIELD_MAP[keyVal];
  if (siteField) {
    tracker.mutatedTags.add(`site:${siteField}`);
  } else {
    tracker.mutatedTags.add(`setting:${keyVal}`);
    if (isPublicVal !== 0 && isPublicVal !== false) {
      tracker.mutatedTags.add("site:publicSettings");
      tracker.mutatedTags.add(`site:publicSettings.${keyVal}`);
      if (typeof rawJsonVal === "string") {
        try {
          collectJsonLeafTags(
            `site:publicSettings.${keyVal}`,
            JSON.parse(rawJsonVal),
            tracker.mutatedTags,
          );
        } catch {
          // Ignore non-JSON values
        }
      }
    }
  }
  if (keyVal === "site.footer") tracker.mutatedTags.add("site:footerHtml");
  if (isGlobalStructuralSetting(keyVal)) tracker.structuralTables.add(`setting:${keyVal}`);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function collectJsonLeafTags(prefix: string, val: unknown, out: Set<string>): void {
  if (isPlainRecord(val)) {
    for (const [k, v] of Object.entries(val)) {
      collectJsonLeafTags(`${prefix}.${k}`, v, out);
    }
    return;
  }
  out.add(prefix);
}

export function recordWriteForStatement(
  sql: string,
  params: readonly unknown[],
  rows: readonly unknown[] | null,
  tracker: WriteProvenanceTracker,
): void {
  const { stripped, stringLiterals } = stripSqlCommentsAndLiterals(sql);
  const dml = parseSqlDml(stripped);
  if (!dml) return;
  const { op, table, setColumns, insertColumns, insertValues } = dml;
  if (isIgnoredProvenanceTable(table)) return;

  if (table === "site_settings") {
    if (tracker.settingsDiffRecorded) return;
    if ((op === "INSERT" || op === "REPLACE") && dml.insertValueRows?.length) {
      let sawKey = false;
      for (const row of dml.insertValueRows) {
        const keyVal = readInsertValue(
          insertColumns,
          row.values,
          "key",
          params,
          stringLiterals,
          row.placeholderOffset,
        );
        if (typeof keyVal === "string") {
          sawKey = true;
          const isPublicVal = readInsertValue(
            insertColumns,
            row.values,
            "is_public",
            params,
            stringLiterals,
            row.placeholderOffset,
          );
          const rawJsonVal = readInsertValue(
            insertColumns,
            row.values,
            "value_json",
            params,
            stringLiterals,
            row.placeholderOffset,
          );
          recordSiteSettingMutation(keyVal, isPublicVal, rawJsonVal, tracker);
        }
      }
      if (!sawKey) {
        tracker.mutatedTags.add("table:site_settings");
        tracker.structuralTables.add("site_settings");
      }
      return;
    }
    const keyVal = readWhereEqualityValue(stripped, "key", params, stringLiterals);
    if (typeof keyVal === "string") {
      const isPublicVal = readWhereEqualityValue(
        stripped,
        "is_public",
        params,
        stringLiterals,
        true,
      );
      const rawJsonVal = readWhereEqualityValue(
        stripped,
        "value_json",
        params,
        stringLiterals,
        true,
      );
      recordSiteSettingMutation(keyVal, isPublicVal, rawJsonVal, tracker);
      return;
    }
    tracker.mutatedTags.add("table:site_settings");
    tracker.structuralTables.add("site_settings");
    return;
  }

  if (table === "users") {
    if (op === "UPDATE" && setColumns.length > 0) {
      for (const col of setColumns) tracker.mutatedTags.add(`table:users.${col}`);
      return;
    }
    tracker.mutatedTags.add("table:users");
    return;
  }

  if (table === "plugin_kv") {
    const pid =
      readWhereEqualityValue(stripped, "plugin_id", params, stringLiterals, op === "UPDATE") ??
      (op === "INSERT" || op === "REPLACE"
        ? readInsertValue(insertColumns, insertValues, "plugin_id", params, stringLiterals)
        : undefined);
    const key =
      readWhereEqualityValue(stripped, "key", params, stringLiterals, op === "UPDATE") ??
      (op === "INSERT" || op === "REPLACE"
        ? readInsertValue(insertColumns, insertValues, "key", params, stringLiterals)
        : undefined);
    if (typeof pid === "string" && typeof key === "string") {
      tracker.mutatedTags.add(`kv:${pid}:${key}`);
      return;
    }
    tracker.mutatedTags.add("table:plugin_kv");
    return;
  }

  const rule = findTableProvenanceRule(table);
  if (rule) {
    if (rule.entityIdColumns && rule.entityIdColumns.length > 0 && rule.entityTagPrefix) {
      if (
        (op === "INSERT" || op === "REPLACE") &&
        rule.insertRequireColumn &&
        rule.insertRequireValue !== undefined
      ) {
        const reqVal = readInsertValue(
          insertColumns,
          insertValues,
          rule.insertRequireColumn,
          params,
          stringLiterals,
        );
        if (typeof reqVal === "string" && reqVal !== rule.insertRequireValue) {
          return;
        }
      }
      if (
        op === "UPDATE" &&
        rule.publicColumns &&
        rule.publicColumns.length > 0 &&
        setColumns.length > 0 &&
        !setColumns.some((c) => rule.publicColumns!.includes(c))
      ) {
        return;
      }

      let foundEntity = false;
      let boundId: number | null = null;
      for (const col of rule.entityIdColumns) {
        const raw =
          readWhereEqualityValue(stripped, col, params, stringLiterals, op === "UPDATE") ??
          (op === "INSERT" || op === "REPLACE"
            ? readInsertValue(insertColumns, insertValues, col, params, stringLiterals)
            : undefined);
        const parsed = parsePositiveId(raw);
        if (parsed !== null) {
          boundId = parsed;
          break;
        }
      }
      if (boundId !== null) {
        tracker.mutatedTags.add(`${rule.entityTagPrefix}:${boundId}`);
        foundEntity = true;
      }
      if (rows && rows.length > 0) {
        for (const r of rows) {
          if (!r || typeof r !== "object") continue;
          const rec = r as Record<string, unknown>;
          for (const col of rule.entityIdColumns) {
            const rid = parsePositiveId(rec[col]);
            if (rid !== null) {
              tracker.mutatedTags.add(`${rule.entityTagPrefix}:${rid}`);
              foundEntity = true;
              break;
            }
          }
        }
      }

      if (rule.listTag) {
        const isStructOp =
          op === "INSERT" ||
          op === "DELETE" ||
          op === "REPLACE" ||
          Boolean(
            rule.structuralColumns?.length &&
              setColumns.some((c) => rule.structuralColumns!.includes(c)),
          );
        if (isStructOp) {
          tracker.mutatedTags.add(rule.listTag);
          if (rule.structural || rule.structuralColumns?.length) {
            tracker.structuralTables.add(rule.structuralTag ?? table);
          }
        } else if (
          rule.listVisibleColumns?.length &&
          setColumns.some((c) => rule.listVisibleColumns!.includes(c))
        ) {
          tracker.mutatedTags.add(rule.listTag);
        } else if (!foundEntity) {
          tracker.mutatedTags.add(rule.listTag);
        }
      } else if (!foundEntity && !rule.structuralColumns?.length) {
        if (!rule.listVisibleColumns?.length && rule.publicColumns?.length) {
          tracker.mutatedTags.add(`table:${table}`);
        }
      }
      return;
    }

    tracker.mutatedTags.add(`table:${table}`);
    if ((op === "INSERT" || op === "DELETE" || op === "REPLACE") && rule.structural) {
      tracker.structuralTables.add(rule.structuralTag ?? table);
    }
    return;
  }

  tracker.mutatedTags.add(`table:${table}`);
  if ((op === "INSERT" || op === "DELETE" || op === "REPLACE") && table.startsWith("plugin_")) {
    tracker.structuralTables.add(table);
  }
}
