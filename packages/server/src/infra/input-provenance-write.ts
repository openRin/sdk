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
  "entries.config",
  "site.i18n",
]);
export const IGNORED_SETTING_KEYS = new Set(["cache.epoch"]);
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

const ENTRY_STRUCTURAL_COLUMNS = new Set([
  "slug",
  "status",
  "type",
  "listed",
  "published_at",
  "locale",
]);
const ENTRY_LIST_VISIBLE_COLUMNS = new Set([
  ...ENTRY_STRUCTURAL_COLUMNS,
  "title",
  "summary",
  "pinned",
  "pinned_at",
  "cover_image",
  "cover_image_variants",
  "category_id",
  "password_hash",
  "sort_order",
]);
const COMMENT_PUBLIC_COLUMNS = new Set([
  "status",
  "content",
  "content_html",
  "author_name",
  "author_email",
  "author_url",
  "avatar_url",
  "parent_id",
  "entry_id",
]);
const STRUCTURAL_TABLES = new Set([
  "entries",
  "entry_translations",
  "entry_tags",
  "tags",
  "categories",
  "moments",
  "friends",
]);
const IGNORED_WRITE_TABLES = new Set([
  "background_jobs",
  "page_input_deps",
  "d1_migrations",
  "entry_stats",
]);

export function isGlobalStructuralSetting(key: string): boolean {
  return GLOBAL_STRUCTURAL_SETTINGS.has(key) || key.startsWith("theme.settings.");
}

export function isIgnoredProvenanceTable(table: string): boolean {
  return (
    IGNORED_WRITE_TABLES.has(table) || table.startsWith("analytics_") || table.startsWith("audit_")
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
): unknown {
  const idx = insertColumns.indexOf(colName);
  if (idx < 0 || idx >= insertValues.length) return undefined;
  return resolveBoundOrLiteral(
    insertValues[idx]!,
    countPlaceholders(insertValues.slice(0, idx).join(",")),
    params,
    stringLiterals,
  );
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
    let keyVal = readWhereEqualityValue(stripped, "key", params, stringLiterals);
    if (keyVal === undefined && (op === "INSERT" || op === "REPLACE")) {
      keyVal = readInsertValue(insertColumns, insertValues, "key", params, stringLiterals);
    }
    if (typeof keyVal === "string" && !IGNORED_SETTING_KEYS.has(keyVal)) {
      const siteField = SITE_PUBLIC_FIELD_MAP[keyVal];
      if (siteField) {
        tracker.mutatedTags.add(`site:${siteField}`);
      } else {
        tracker.mutatedTags.add(`setting:${keyVal}`);
        const isPublicVal =
          op === "INSERT" || op === "REPLACE"
            ? readInsertValue(insertColumns, insertValues, "is_public", params, stringLiterals)
            : readWhereEqualityValue(stripped, "is_public", params, stringLiterals, true);
        if (isPublicVal !== 0 && isPublicVal !== false) {
          tracker.mutatedTags.add("site:publicSettings");
          tracker.mutatedTags.add(`site:publicSettings.${keyVal}`);
          const rawJsonVal =
            op === "INSERT" || op === "REPLACE"
              ? readInsertValue(insertColumns, insertValues, "value_json", params, stringLiterals)
              : readWhereEqualityValue(stripped, "value_json", params, stringLiterals, true);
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
    return;
  }

  if (table === "entry_embeds") {
    const boundId = parsePositiveId(
      readWhereEqualityValue(stripped, "entry_id", params, stringLiterals, op === "UPDATE") ??
        (op === "INSERT" || op === "REPLACE"
          ? readInsertValue(insertColumns, insertValues, "entry_id", params, stringLiterals)
          : undefined),
    );
    if (boundId !== null) tracker.mutatedTags.add(`entry:${boundId}`);
    if (rows) {
      for (const r of rows) {
        const rid =
          r && typeof r === "object"
            ? parsePositiveId((r as Record<string, unknown>).entry_id)
            : null;
        if (rid !== null) tracker.mutatedTags.add(`entry:${rid}`);
      }
    }
    return;
  }

  if (table === "entries" || table === "entry_translations") {
    const boundId = parsePositiveId(
      readWhereEqualityValue(stripped, "entry_id", params, stringLiterals, op === "UPDATE") ??
        readWhereEqualityValue(stripped, "id", params, stringLiterals, op === "UPDATE"),
    );
    if (boundId !== null) tracker.mutatedTags.add(`entry:${boundId}`);
    if (rows) {
      for (const r of rows) {
        const rid =
          r && typeof r === "object"
            ? parsePositiveId(
                (r as Record<string, unknown>).entry_id ?? (r as Record<string, unknown>).id,
              )
            : null;
        if (rid !== null) tracker.mutatedTags.add(`entry:${rid}`);
      }
    }
    if (
      op === "INSERT" ||
      op === "DELETE" ||
      op === "REPLACE" ||
      setColumns.some((c) => ENTRY_STRUCTURAL_COLUMNS.has(c))
    ) {
      tracker.mutatedTags.add("entries:list");
      tracker.structuralTables.add("entries");
    } else if (setColumns.some((c) => ENTRY_LIST_VISIBLE_COLUMNS.has(c))) {
      tracker.mutatedTags.add("entries:list");
    } else if (boundId === null && (!rows || rows.length === 0)) {
      tracker.mutatedTags.add("entries:list");
    }
    return;
  }

  if (table === "comments") {
    if (op === "INSERT" || op === "REPLACE") {
      const statusVal = readInsertValue(
        insertColumns,
        insertValues,
        "status",
        params,
        stringLiterals,
      );
      if (typeof statusVal === "string" && statusVal !== "approved") return;
      const eid = parsePositiveId(
        readInsertValue(insertColumns, insertValues, "entry_id", params, stringLiterals),
      );
      if (eid !== null) {
        tracker.mutatedTags.add(`comments:entry:${eid}`);
        return;
      }
    }
    if (
      op === "UPDATE" &&
      setColumns.length > 0 &&
      !setColumns.some((c) => COMMENT_PUBLIC_COLUMNS.has(c))
    ) {
      return;
    }
    const eid = parsePositiveId(
      readWhereEqualityValue(stripped, "entry_id", params, stringLiterals, op === "UPDATE"),
    );
    if (eid !== null) {
      tracker.mutatedTags.add(`comments:entry:${eid}`);
      return;
    }
    if (rows && rows.length > 0) {
      let hit = false;
      for (const r of rows) {
        const rid =
          r && typeof r === "object"
            ? parsePositiveId((r as Record<string, unknown>).entry_id)
            : null;
        if (rid !== null) {
          tracker.mutatedTags.add(`comments:entry:${rid}`);
          hit = true;
        }
      }
      if (hit) return;
    }
    tracker.mutatedTags.add("table:comments");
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
      if (op === "INSERT" || op === "DELETE") tracker.structuralTables.add(`plugin:${pid}`);
      return;
    }
    tracker.mutatedTags.add("table:plugin_kv");
    return;
  }

  tracker.mutatedTags.add(`table:${table}`);
  if (
    (op === "INSERT" || op === "DELETE" || op === "REPLACE") &&
    (STRUCTURAL_TABLES.has(table) || table.startsWith("plugin_"))
  ) {
    tracker.structuralTables.add(table);
  }
}
