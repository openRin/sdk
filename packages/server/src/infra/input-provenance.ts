import { normalizePluginTablePrefix } from "@openrin/db";
import { getActiveReadTraceDeps, wrapD1WithRecorder } from "./input-provenance-d1.ts";
import {
  findTableProvenanceRule,
  findTablesForEntityTag,
  registerPrivatePluginPrefix,
  registerSettingProvenance,
  registerTableProvenance,
  resetProvenanceRegistry,
  type SettingProvenanceRule,
  type TableProvenanceRule,
} from "./input-provenance-registry.ts";
import {
  extractReadTables,
  extractSelectColumnsForTable,
  readWhereEqualityValue,
  readWhereInValues,
  stripSqlCommentsAndLiterals,
} from "./input-provenance-sql.ts";
import {
  IGNORED_SETTING_KEYS,
  isGlobalStructuralSetting,
  isIgnoredProvenanceTable,
  recordWriteForStatement,
  SITE_PUBLIC_FIELD_MAP,
  type WriteProvenanceSnapshot,
  type WriteProvenanceTracker,
} from "./input-provenance-write.ts";

export type { WriteProvenanceSnapshot, WriteProvenanceTracker };
export { recordWriteForStatement };

const RESPONSE_PROVENANCE = new WeakMap<Response, WriteProvenanceSnapshot>();

export function createWriteProvenanceTracker(): WriteProvenanceTracker {
  return { mutatedTags: new Set<string>(), structuralTables: new Set<string>() };
}

export function snapshotWriteProvenance(tracker: WriteProvenanceTracker): WriteProvenanceSnapshot {
  return {
    mutatedTags: [...tracker.mutatedTags],
    structuralTables: [...tracker.structuralTables],
  };
}

export function attachWriteProvenance(res: Response, tracker: WriteProvenanceTracker): void {
  RESPONSE_PROVENANCE.set(res, snapshotWriteProvenance(tracker));
}

export function consumeWriteProvenance(res: Response): WriteProvenanceSnapshot | null {
  return RESPONSE_PROVENANCE.get(res) ?? null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Recursively trace property accesses on plain objects (`site:i18n.defaultLocale`, `setting:comments.config.gravatarEnabled`). */
export function createFieldTraceProxy<T>(target: T, prefix: string, deps: Set<string>): T {
  if (!isPlainObject(target)) return target;
  const sep = prefix.includes(":") ? "." : ":";
  const childCache = new Map<PropertyKey, unknown>();
  return new Proxy(target, {
    get(obj, prop, receiver) {
      if (typeof prop === "symbol" || prop === "toJSON" || prop === "then") {
        return Reflect.get(obj, prop, receiver);
      }
      const key = String(prop);
      if (key.startsWith("__")) return Reflect.get(obj, prop, receiver);
      const value = Reflect.get(obj, prop, receiver);
      if (typeof value === "function") return value.bind(obj);
      const path = `${prefix}${sep}${key}`;
      if (isPlainObject(value)) {
        let nested = childCache.get(prop);
        if (!nested) {
          nested = createFieldTraceProxy(value, path, deps);
          childCache.set(prop, nested);
        }
        return nested;
      }
      deps.add(path);
      return value;
    },
  });
}

/** Replace coarse `setting:<key>` tag with field-level Proxy tracking for a parsed JSON setting object. */
export function traceJsonSettingRead<T>(key: string, value: T, deps?: Set<string>): T {
  if (!deps || !isPlainObject(value)) return value;
  deps.delete(`setting:${key}`);
  return createFieldTraceProxy(value, `setting:${key}`, deps);
}

function diffJsonValues(
  prefix: string,
  prevVal: unknown,
  nextVal: unknown,
  out: Set<string>,
): void {
  if (Object.is(prevVal, nextVal)) return;
  if (isPlainObject(prevVal) && isPlainObject(nextVal)) {
    const keys = new Set([...Object.keys(prevVal), ...Object.keys(nextVal)]);
    for (const k of keys) diffJsonValues(`${prefix}.${k}`, prevVal[k], nextVal[k], out);
    return;
  }
  if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) out.add(prefix);
}

export function recordSettingDiffTags(
  key: string,
  prevRaw: string | undefined,
  nextValue: unknown,
  isPublic: boolean,
  tracker: WriteProvenanceTracker,
): void {
  if (IGNORED_SETTING_KEYS.has(key)) return;
  tracker.settingsDiffRecorded = true;
  let prevParsed: unknown;
  if (prevRaw !== undefined) {
    try {
      prevParsed = JSON.parse(prevRaw);
    } catch {
      prevParsed = undefined;
    }
  }
  if (isPublic) {
    const siteField = SITE_PUBLIC_FIELD_MAP[key];
    if (siteField) {
      tracker.mutatedTags.add(`site:${siteField}`);
      if (key === "site.footer") tracker.mutatedTags.add("site:footerHtml");
      diffJsonValues(`site:${siteField}`, prevParsed, nextValue, tracker.mutatedTags);
    } else {
      tracker.mutatedTags.add(`setting:${key}`);
      tracker.mutatedTags.add("site:publicSettings");
      tracker.mutatedTags.add(`site:publicSettings.${key}`);
      diffJsonValues(`setting:${key}`, prevParsed, nextValue, tracker.mutatedTags);
      diffJsonValues(`site:publicSettings.${key}`, prevParsed, nextValue, tracker.mutatedTags);
    }
  } else {
    diffJsonValues(`setting:${key}`, prevParsed, nextValue, tracker.mutatedTags);
  }
  if (isGlobalStructuralSetting(key)) {
    tracker.structuralTables.add(`setting:${key}`);
  }
}

function parsePositiveId(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

export function recordReadForStatement(
  sql: string,
  params: readonly unknown[],
  rows: readonly unknown[] | null,
  deps: Set<string>,
): void {
  const { stripped, stringLiterals } = stripSqlCommentsAndLiterals(sql);
  if (!/^\s*(?:WITH\b|SELECT\b)/i.test(stripped)) return;
  for (const table of extractReadTables(stripped)) {
    if (isIgnoredProvenanceTable(table)) continue;
    if (table === "site_settings") {
      const key = readWhereEqualityValue(stripped, "key", params, stringLiterals);
      if (typeof key === "string" && key.trim() && !IGNORED_SETTING_KEYS.has(key.trim())) {
        deps.add(`setting:${key.trim()}`);
        continue;
      }
      const inKeys = readWhereInValues(stripped, "key", params, stringLiterals);
      if (inKeys && inKeys.length > 0) {
        let added = false;
        for (const k of inKeys) {
          if (typeof k === "string" && k.trim() && !IGNORED_SETTING_KEYS.has(k.trim())) {
            deps.add(`setting:${k.trim()}`);
            added = true;
          }
        }
        if (added) continue;
      }
      deps.add("table:site_settings");
      continue;
    }
    const rule = findTableProvenanceRule(table);
    if (rule?.entityIdColumns && rule.entityIdColumns.length > 0 && rule.entityTagPrefix) {
      let idVal: number | null = null;
      for (const col of rule.entityIdColumns) {
        const parsed = parsePositiveId(
          readWhereEqualityValue(stripped, col, params, stringLiterals),
        );
        if (parsed !== null) {
          idVal = parsed;
          break;
        }
      }
      if (idVal !== null) {
        deps.add(`${rule.entityTagPrefix}:${idVal}`);
        continue;
      }
      if (
        rule.slugLookupRowIdColumns?.length &&
        /\bslug\s*=/i.test(stripped) &&
        rows &&
        rows.length > 0
      ) {
        let found = false;
        for (const r of rows) {
          if (!r || typeof r !== "object") continue;
          const rec = r as Record<string, unknown>;
          for (const col of rule.slugLookupRowIdColumns) {
            const rid = parsePositiveId(rec[col]);
            if (rid !== null) {
              deps.add(`${rule.entityTagPrefix}:${rid}`);
              found = true;
              break;
            }
          }
        }
        if (found) continue;
      }
      deps.add(rule.listTag ?? `table:${table}`);
      continue;
    }
    if (table === "plugin_kv") {
      const pid = readWhereEqualityValue(stripped, "plugin_id", params, stringLiterals);
      const key = readWhereEqualityValue(stripped, "key", params, stringLiterals);
      deps.add(
        typeof pid === "string" && typeof key === "string" ? `kv:${pid}:${key}` : "table:plugin_kv",
      );
      continue;
    }
    if (table === "users") {
      const cols = extractSelectColumnsForTable(stripped, "users");
      if (cols) for (const c of cols) deps.add(`table:users.${c}`);
      else deps.add("table:users");
      continue;
    }
    deps.add(`table:${table}`);
  }
}

export function wrapD1ForReadTrace(db: D1Database, deps: Set<string>): D1Database {
  return wrapD1WithRecorder(
    db,
    (sql, params, rows) => recordReadForStatement(sql, params, rows, deps),
    deps,
  );
}

export function wrapD1ForWriteTrace(db: D1Database, tracker: WriteProvenanceTracker): D1Database {
  return wrapD1WithRecorder(db, (sql, params, rows) =>
    recordWriteForStatement(sql, params, rows, tracker),
  );
}

export {
  deletePageInputDeps,
  isPublicFallbackTag,
  type LookupAffectedPagesResult,
  lookupAffectedPages,
  normalizePageInputDepTags,
  PAGE_INPUT_DEPS_R2_KEY,
  type PageInputDepsEntry,
  replacePageInputDeps,
  syncPageInputDepsInR2,
} from "./page-input-deps.ts";
export {
  findTablesForEntityTag,
  getActiveReadTraceDeps,
  normalizePluginTablePrefix,
  registerPrivatePluginPrefix,
  registerSettingProvenance,
  registerTableProvenance,
  resetProvenanceRegistry,
  type SettingProvenanceRule,
  type TableProvenanceRule,
};
