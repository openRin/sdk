import { isMissingTableError } from "@openrin/core";
import {
  findTablesForEntityTag,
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
  "table:sessions",
  "table:api_tokens",
  "table:oauth_accounts",
  "table:site_assets",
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

export const PAGE_INPUT_DEPS_R2_KEY = "_rin_mirror_deps.json";

interface PageInputDepsR2Payload {
  version: 1;
  byPath: Record<string, string[]>;
}

function sameSortedStringArrays(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const MAX_R2_CAS_ATTEMPTS = 5;

async function readPageInputDepsFromR2(bucket: R2Bucket): Promise<{
  exists: boolean;
  etag?: string;
  malformed: boolean;
  byPath: Record<string, string[]>;
}> {
  const obj = await bucket.get(PAGE_INPUT_DEPS_R2_KEY);
  if (!obj) return { exists: false, malformed: false, byPath: {} };
  try {
    const parsed = JSON.parse(await obj.text()) as Partial<PageInputDepsR2Payload> | null;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      parsed.byPath &&
      typeof parsed.byPath === "object" &&
      !Array.isArray(parsed.byPath)
    ) {
      return { exists: true, etag: obj.etag, malformed: false, byPath: parsed.byPath };
    }
    console.warn("[page-input-deps] Malformed R2 deps index; skipping destructive overwrite.");
    return { exists: true, etag: obj.etag, malformed: true, byPath: {} };
  } catch (err) {
    console.warn("[page-input-deps] Failed parsing R2 deps index:", err);
    return { exists: true, etag: obj.etag, malformed: true, byPath: {} };
  }
}

/**
 * Diff-updates the reverse dependency index stored in R2 (`_rin_mirror_deps.json`).
 * Returns `true` if the object was written, `false` if unchanged or skipped (0 Class A writes).
 */
export async function syncPageInputDepsInR2(
  bucket: R2Bucket,
  upserts: readonly PageInputDepsEntry[],
  deletedPaths: readonly string[] = [],
): Promise<boolean> {
  if (upserts.length === 0 && deletedPaths.length === 0) return false;
  for (let attempt = 0; attempt < MAX_R2_CAS_ATTEMPTS; attempt += 1) {
    const current = await readPageInputDepsFromR2(bucket);
    if (current.malformed) {
      console.warn(
        "[page-input-deps] Refusing to overwrite malformed R2 deps index; repair or delete the object first.",
      );
      return false;
    }
    const nextByPath: Record<string, string[]> = { ...current.byPath };
    let changed = false;

    for (const entry of upserts) {
      const path = entry.path.trim();
      if (!path) continue;
      const normalized = normalizePageInputDepTags(entry.tags).sort();
      const prev = nextByPath[path];
      if (normalized.length === 0) {
        if (prev !== undefined) {
          delete nextByPath[path];
          changed = true;
        }
        continue;
      }
      if (!sameSortedStringArrays(prev, normalized)) {
        nextByPath[path] = normalized;
        changed = true;
      }
    }

    for (const rawPath of deletedPaths) {
      const path = rawPath.trim();
      if (!path) continue;
      if (path in nextByPath) {
        delete nextByPath[path];
        changed = true;
      }
    }

    if (!changed && current.exists) return false;
    const payload: PageInputDepsR2Payload = { version: 1, byPath: nextByPath };
    const onlyIf: R2Conditional = current.exists
      ? { etagMatches: current.etag }
      : { etagDoesNotMatch: "*" };
    const putRes = await bucket.put(PAGE_INPUT_DEPS_R2_KEY, JSON.stringify(payload), {
      httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
      onlyIf,
    });
    if (putRes === null) {
      continue;
    }
    return true;
  }
  throw new Error(
    `[page-input-deps] Failed to update R2 deps index after ${MAX_R2_CAS_ATTEMPTS} CAS attempts`,
  );
}

export async function replacePageInputDeps(
  db: D1Database,
  entries: readonly PageInputDepsEntry[],
  bucket?: R2Bucket | null,
): Promise<void> {
  if (entries.length === 0) return;
  if (bucket) {
    await syncPageInputDepsInR2(bucket, entries, []);
    return;
  }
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

export async function deletePageInputDeps(
  db: D1Database,
  paths: readonly string[],
  bucket?: R2Bucket | null,
): Promise<void> {
  const clean = [...new Set(paths.map((p) => p.trim()).filter(Boolean))];
  if (clean.length === 0) return;
  if (bucket) {
    await syncPageInputDepsInR2(bucket, [], clean);
    return;
  }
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

function resolveLegacyTableFallbackTags(
  unmatchedTags: readonly string[],
  exclude: ReadonlySet<string>,
): string[] {
  const out = new Set<string>();
  for (const tag of unmatchedTags) {
    for (const table of findTablesForEntityTag(tag)) {
      const legacyTag = `table:${table}`;
      if (!exclude.has(legacyTag)) out.add(legacyTag);
    }
  }
  return [...out];
}

export async function lookupAffectedPages(
  db: D1Database,
  tags: readonly string[],
  limit = 200,
  bucket?: R2Bucket | null,
): Promise<LookupAffectedPagesResult> {
  const cleanTags = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
  if (cleanTags.length === 0) {
    return { paths: [], overflow: false, hasIndex: true };
  }
  const tagSet = new Set(cleanTags);
  if (bucket) {
    try {
      const r2Index = await readPageInputDepsFromR2(bucket);
      if (r2Index.exists) {
        const matchedSet = new Set<string>();
        const directHitTags = new Set<string>();
        let hasAny = false;
        for (const [path, pathTags] of Object.entries(r2Index.byPath)) {
          hasAny = true;
          if (!Array.isArray(pathTags)) continue;
          let hit = false;
          for (const t of pathTags) {
            if (tagSet.has(t)) {
              directHitTags.add(t);
              hit = true;
            }
          }
          if (hit) {
            matchedSet.add(path);
            if (matchedSet.size > limit) {
              return { paths: [], overflow: true, hasIndex: true };
            }
          }
        }
        const unmatchedTags = cleanTags.filter((t) => !directHitTags.has(t));
        const fallbackTags = resolveLegacyTableFallbackTags(unmatchedTags, tagSet);
        if (fallbackTags.length > 0) {
          const fallbackSet = new Set(fallbackTags);
          for (const [path, pathTags] of Object.entries(r2Index.byPath)) {
            if (matchedSet.has(path)) continue;
            if (Array.isArray(pathTags) && pathTags.some((t) => fallbackSet.has(t))) {
              matchedSet.add(path);
              if (matchedSet.size > limit) {
                return { paths: [], overflow: true, hasIndex: true };
              }
            }
          }
        }
        return { paths: [...matchedSet], overflow: false, hasIndex: hasAny };
      }
    } catch (err) {
      console.warn("[page-input-deps] R2 lookup failed; falling back to D1:", err);
    }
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
    const candidateEntityTags = cleanTags.filter((t) => findTablesForEntityTag(t).length > 0);
    if (candidateEntityTags.length > 0) {
      let unmatchedTags: string[] = [];
      if (matched.size === 0) {
        unmatchedTags = candidateEntityTags;
      } else if (cleanTags.length > 1) {
        const directHitTags = new Set<string>();
        for (let i = 0; i < candidateEntityTags.length; i += MAX_IN_PARAMS) {
          const chunk = candidateEntityTags.slice(i, i + MAX_IN_PARAMS);
          const placeholders = chunk.map(() => "?").join(",");
          const tagRes = await db
            .prepare(`SELECT DISTINCT tag FROM page_input_deps WHERE tag IN (${placeholders})`)
            .bind(...chunk)
            .all<{ tag: string }>();
          for (const row of tagRes.results ?? []) {
            if (row.tag) directHitTags.add(row.tag);
          }
        }
        unmatchedTags = candidateEntityTags.filter((t) => !directHitTags.has(t));
      }
      const fallbackTags = resolveLegacyTableFallbackTags(unmatchedTags, tagSet);
      for (let i = 0; i < fallbackTags.length; i += MAX_IN_PARAMS) {
        const chunk = fallbackTags.slice(i, i + MAX_IN_PARAMS);
        const placeholders = chunk.map(() => "?").join(",");
        const remaining = limit + 1 - matched.size;
        const res = await db
          .prepare(
            `SELECT DISTINCT path FROM page_input_deps WHERE tag IN (${placeholders}) LIMIT ?`,
          )
          .bind(...chunk, remaining)
          .all<{ path: string }>();
        for (const row of res.results ?? []) {
          if (row.path) matched.add(row.path);
          if (matched.size > limit) {
            return { paths: [], overflow: true, hasIndex: true };
          }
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
