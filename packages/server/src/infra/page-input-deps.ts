import { isMissingTableError } from "@openrin/core";
import {
  isRegisteredIgnoredTable,
  isRegisteredPrivateSetting,
  isRegisteredPrivateTable,
} from "./input-provenance-registry.ts";

const MAX_IN_PARAMS = 80;
const MAX_DELETE_TAGS_PER_STMT = MAX_IN_PARAMS - 1;
const MAX_INSERT_PAIRS_PER_STMT = Math.floor(MAX_IN_PARAMS / 2);
const MAX_BATCH_STMTS = 80;

const DROPPED_PAGE_DEP_TAGS = new Set([
  "site:modules",
  "site:i18n",
  "site:theme",
  "site:activeThemeId",
  "site:themeSettings",
  "site:cacheEpoch",
  "site:initialized",
  "site:embeddedAdminEnabled",
  "site:turnstileSiteKey",
  "site:appVersion",
  "table:background_jobs",
  "table:page_input_deps",
  "table:d1_migrations",
  "table:plugin_tables",
]);

const DROPPED_PAGE_DEP_PREFIXES = [
  "site:modules.",
  "site:i18n.",
  "site:theme.",
  "site:themeSettings.",
  "table:audit_",
] as const;

export function normalizePageInputDepTags(tags: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of tags) {
    const tag = raw.trim();
    if (!tag) continue;
    if (DROPPED_PAGE_DEP_TAGS.has(tag)) continue;
    if (DROPPED_PAGE_DEP_PREFIXES.some((prefix) => tag.startsWith(prefix))) continue;
    if (tag.startsWith("table:") && isRegisteredIgnoredTable(tag.slice("table:".length))) {
      continue;
    }
    if (tag.startsWith("site:siteFaviconVariants.")) {
      out.add("site:siteFaviconVariants");
      continue;
    }
    if (tag.startsWith("site:siteAvatarVariants.")) {
      out.add("site:siteAvatarVariants");
      continue;
    }
    out.add(tag);
  }
  return [...out];
}

export interface PageInputDepsEntry {
  path: string;
  tags: readonly string[];
}

export interface LookupAffectedPagesResult {
  paths: string[];
  overflow: boolean;
  hasIndex: boolean;
}

export async function replacePageInputDeps(
  db: D1Database,
  entries: readonly PageInputDepsEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  const targetByPath = new Map<string, Set<string>>();
  for (const entry of entries) {
    const path = entry.path.trim();
    if (!path) continue;
    targetByPath.set(path, new Set(normalizePageInputDepTags(entry.tags)));
  }
  if (targetByPath.size === 0) return;

  const targetPaths = [...targetByPath.keys()];
  const existingByPath = new Map<string, Set<string>>();
  try {
    for (let i = 0; i < targetPaths.length; i += MAX_IN_PARAMS) {
      const chunk = targetPaths.slice(i, i + MAX_IN_PARAMS);
      const placeholders = chunk.map(() => "?").join(",");
      const res = await db
        .prepare(`SELECT path, tag FROM page_input_deps WHERE path IN (${placeholders})`)
        .bind(...chunk)
        .all<{ path: string; tag: string }>();
      for (const row of res.results ?? []) {
        if (!row.path || !row.tag) continue;
        let set = existingByPath.get(row.path);
        if (!set) {
          set = new Set<string>();
          existingByPath.set(row.path, set);
        }
        set.add(row.tag);
      }
    }
  } catch (err) {
    if (isMissingTableError(err)) return;
    throw err;
  }

  const stmts: D1PreparedStatement[] = [];
  for (const [path, nextSet] of targetByPath) {
    const existingSet = existingByPath.get(path);
    const toDelete: string[] = [];
    if (existingSet) {
      for (const tag of existingSet) {
        if (!nextSet.has(tag)) toDelete.push(tag);
      }
    }
    const toInsert: string[] = [];
    for (const tag of nextSet) {
      if (!existingSet?.has(tag)) toInsert.push(tag);
    }
    for (let i = 0; i < toDelete.length; i += MAX_DELETE_TAGS_PER_STMT) {
      const chunk = toDelete.slice(i, i + MAX_DELETE_TAGS_PER_STMT);
      const placeholders = chunk.map(() => "?").join(",");
      stmts.push(
        db
          .prepare(`DELETE FROM page_input_deps WHERE path = ? AND tag IN (${placeholders})`)
          .bind(path, ...chunk),
      );
    }
    for (let i = 0; i < toInsert.length; i += MAX_INSERT_PAIRS_PER_STMT) {
      const chunk = toInsert.slice(i, i + MAX_INSERT_PAIRS_PER_STMT);
      const placeholders = chunk.map(() => "(?, ?)").join(",");
      const params: string[] = [];
      for (const tag of chunk) {
        params.push(tag, path);
      }
      stmts.push(
        db
          .prepare(`INSERT OR IGNORE INTO page_input_deps (tag, path) VALUES ${placeholders}`)
          .bind(...params),
      );
    }
  }
  if (stmts.length === 0) return;
  try {
    for (let i = 0; i < stmts.length; i += MAX_BATCH_STMTS) {
      await db.batch(stmts.slice(i, i + MAX_BATCH_STMTS));
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
}

export async function deletePageInputDeps(db: D1Database, paths: readonly string[]): Promise<void> {
  const clean = [...new Set(paths.map((p) => p.trim()).filter(Boolean))];
  if (clean.length === 0) return;
  try {
    for (let i = 0; i < clean.length; i += MAX_IN_PARAMS) {
      const chunk = clean.slice(i, i + MAX_IN_PARAMS);
      const placeholders = chunk.map(() => "?").join(",");
      await db
        .prepare(`DELETE FROM page_input_deps WHERE path IN (${placeholders})`)
        .bind(...chunk)
        .run();
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
}

export async function lookupAffectedPages(
  db: D1Database,
  tags: readonly string[],
  limit = 200,
): Promise<LookupAffectedPagesResult> {
  const cleanTags = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
  if (cleanTags.length === 0) {
    return { paths: [], overflow: false, hasIndex: true };
  }
  const matched = new Set<string>();
  try {
    for (let i = 0; i < cleanTags.length; i += MAX_IN_PARAMS) {
      const chunk = cleanTags.slice(i, i + MAX_IN_PARAMS);
      const placeholders = chunk.map(() => "?").join(",");
      const remaining = limit + 1 - matched.size;
      const res = await db
        .prepare(`SELECT DISTINCT path FROM page_input_deps WHERE tag IN (${placeholders}) LIMIT ?`)
        .bind(...chunk, remaining)
        .all<{ path: string }>();
      for (const row of res.results ?? []) {
        if (row.path) matched.add(row.path);
        if (matched.size > limit) {
          return { paths: [], overflow: true, hasIndex: true };
        }
      }
    }
    if (matched.size > 0) {
      return { paths: [...matched], overflow: false, hasIndex: true };
    }
    const anyRow = await db
      .prepare("SELECT 1 AS hit FROM page_input_deps LIMIT 1")
      .first<{ hit?: number }>();
    return { paths: [], overflow: false, hasIndex: Boolean(anyRow?.hit) };
  } catch (err) {
    if (isMissingTableError(err)) {
      return { paths: [], overflow: false, hasIndex: false };
    }
    throw err;
  }
}

const PRIVATE_FALLBACK_TAG_PREFIXES = [
  "table:background_jobs",
  "table:sessions",
  "table:api_tokens",
  "table:oauth_accounts",
  "table:audit_",
  "table:site_assets",
  "table:plugin_tables",
  "table:d1_migrations",
  "table:users.password_hash",
  "table:users.last_login_at",
  "table:users.email",
  "setting:ai.",
  "setting:storage.",
  "setting:admin.",
  "setting:cache.epoch",
];

/** Fallback filter for non-mirror Edge-Cache-only sites when `page_input_deps` has no rows yet. */
export function isPublicFallbackTag(tag: string): boolean {
  const lower = tag.trim().toLowerCase();
  if (!lower) return false;
  if (PRIVATE_FALLBACK_TAG_PREFIXES.some((prefix) => lower.startsWith(prefix))) return false;
  if (lower.startsWith("table:")) {
    const tablePart = lower.slice("table:".length).split(".")[0] ?? "";
    if (tablePart && isRegisteredPrivateTable(tablePart)) return false;
  }
  if (lower.startsWith("setting:")) {
    const keyPart = lower.slice("setting:".length);
    if (keyPart && isRegisteredPrivateSetting(keyPart)) return false;
  }
  return true;
}
