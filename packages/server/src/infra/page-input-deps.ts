import { isMissingTableError } from "@openrin/core";

const MAX_IN_PARAMS = 80;
const MAX_BATCH_STMTS = 80;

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
  const stmts: D1PreparedStatement[] = [];
  for (const entry of entries) {
    const path = entry.path.trim();
    if (!path) continue;
    stmts.push(db.prepare("DELETE FROM page_input_deps WHERE path = ?").bind(path));
    const uniqueTags = [...new Set(entry.tags.map((t) => t.trim()).filter(Boolean))];
    for (const tag of uniqueTags) {
      stmts.push(
        db
          .prepare("INSERT OR IGNORE INTO page_input_deps (tag, path) VALUES (?, ?)")
          .bind(tag, path),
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
  "table:notification_",
  "table:analytics_",
  "table:audit_",
  "table:plugin_mailbox_",
  "table:plugin_db_migrator_",
  "table:site_assets",
  "table:plugin_tables",
  "table:d1_migrations",
  "table:users.password_hash",
  "table:users.last_login_at",
  "table:users.email",
  "setting:notifications",
  "setting:ai.",
  "setting:storage.",
  "setting:oauth",
  "setting:admin.",
  "setting:mcp",
  "setting:cache.epoch",
];

/** Fallback filter for non-mirror Edge-Cache-only sites when `page_input_deps` has no rows yet. */
export function isPublicFallbackTag(tag: string): boolean {
  const lower = tag.trim().toLowerCase();
  if (!lower) return false;
  return !PRIVATE_FALLBACK_TAG_PREFIXES.some((prefix) => lower.startsWith(prefix));
}
