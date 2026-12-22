import { PROTECTED_HOST_TABLES } from "@openrin/contracts";

export interface PluginKvStoreLike {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<Array<{ key: string; value: unknown; updatedAt: string }>>;
}

/**
 * Protected host and platform tables that no plugin may claim or drop.
 */
export const CORE_HOST_TABLES: ReadonlySet<string> = PROTECTED_HOST_TABLES;

export const SAFE_TABLE_IDENT_RE = /^[a-z_][a-z0-9_]*$/i;

export function escapeLikePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Computes the exclusive UTF-8 / Unicode scalar upper bound for a prefix range scan
 * (`key >= prefix AND key < upper`). Returns `null` when the prefix is empty or
 * consists solely of U+10FFFF code points.
 */
export function computePrefixUpperBound(prefix: string): string | null {
  if (!prefix) return null;
  const codePoints = Array.from(prefix, (ch) => ch.codePointAt(0)!);
  for (let i = codePoints.length - 1; i >= 0; i--) {
    const cp = codePoints[i]!;
    if (cp >= 0x10ffff) {
      continue;
    }
    const nextCp = cp === 0xd7ff ? 0xe000 : cp + 1;
    return `${codePoints
      .slice(0, i)
      .map((c) => String.fromCodePoint(c))
      .join("")}${String.fromCodePoint(nextCp)}`;
  }
  return null;
}

export function normalizePluginTablePrefix(pluginId: string): string {
  return `plugin_${pluginId.replaceAll("-", "_")}_`;
}

export function validatePluginTableName(pluginId: string, name: string): string {
  const prefix = normalizePluginTablePrefix(pluginId);
  const full = name.startsWith(prefix) ? name : `${prefix}${name}`;
  if (!SAFE_TABLE_IDENT_RE.test(full) || CORE_HOST_TABLES.has(full)) {
    throw new Error(`Invalid plugin table name "${full}" for plugin "${pluginId}"`);
  }
  return full;
}

export function createPluginKvStore(db: D1Database, pluginId: string): PluginKvStoreLike {
  return {
    async get<T = unknown>(key: string): Promise<T | null> {
      const row = await db
        .prepare("SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ? LIMIT 1")
        .bind(pluginId, key)
        .first<{ value_json?: string }>();
      if (!row?.value_json) return null;
      try {
        return JSON.parse(row.value_json) as T;
      } catch {
        return null;
      }
    },

    async set(key: string, value: unknown): Promise<void> {
      const now = new Date().toISOString();
      await db
        .prepare(
          "INSERT INTO plugin_kv (plugin_id, key, value_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(plugin_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        )
        .bind(pluginId, key, JSON.stringify(value ?? null), now)
        .run();
    },

    async delete(key: string): Promise<void> {
      await db
        .prepare("DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?")
        .bind(pluginId, key)
        .run();
    },

    async list(
      prefix?: string,
    ): Promise<Array<{ key: string; value: unknown; updatedAt: string }>> {
      let res: D1Result<{ key: string; value_json: string; updated_at: string }>;
      if (prefix) {
        const upper = computePrefixUpperBound(prefix);
        res =
          upper !== null
            ? await db
                .prepare(
                  "SELECT key, value_json, updated_at FROM plugin_kv WHERE plugin_id = ? AND key >= ? AND key < ? ORDER BY key ASC",
                )
                .bind(pluginId, prefix, upper)
                .all<{ key: string; value_json: string; updated_at: string }>()
            : await db
                .prepare(
                  "SELECT key, value_json, updated_at FROM plugin_kv WHERE plugin_id = ? AND key >= ? ORDER BY key ASC",
                )
                .bind(pluginId, prefix)
                .all<{ key: string; value_json: string; updated_at: string }>();
      } else {
        res = await db
          .prepare(
            "SELECT key, value_json, updated_at FROM plugin_kv WHERE plugin_id = ? ORDER BY key ASC",
          )
          .bind(pluginId)
          .all<{ key: string; value_json: string; updated_at: string }>();
      }

      return (res.results ?? []).map((row) => {
        let value: unknown = null;
        try {
          value = JSON.parse(row.value_json);
        } catch {
          value = null;
        }
        return { key: row.key, value, updatedAt: row.updated_at };
      });
    },
  };
}

export async function recordPluginOwnedTablesBatch(
  db: D1Database,
  entries: ReadonlyArray<{ pluginId: string; tables: readonly string[] }>,
): Promise<void> {
  const seen = new Set<string>();
  const rows: Array<{ pluginId: string; tableName: string }> = [];
  for (const entry of entries) {
    for (const tableName of entry.tables) {
      if (!SAFE_TABLE_IDENT_RE.test(tableName) || CORE_HOST_TABLES.has(tableName)) continue;
      const key = `${entry.pluginId}\0${tableName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ pluginId: entry.pluginId, tableName });
    }
  }
  if (rows.length === 0) return;
  const now = new Date().toISOString();
  await db.batch(
    rows.map(({ pluginId, tableName }) =>
      db
        .prepare(
          "INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name, created_at) VALUES (?, ?, ?)",
        )
        .bind(pluginId, tableName, now),
    ),
  );
}

export async function recordPluginOwnedTables(
  db: D1Database,
  pluginId: string,
  tables: readonly string[],
): Promise<void> {
  return recordPluginOwnedTablesBatch(db, [{ pluginId, tables }]);
}

export interface PreloadedPluginTablesData {
  readonly registeredRows?: readonly { plugin_id: string; table_name: string }[];
  readonly sqliteTables?: readonly string[];
}

export async function listAllOwnedPluginTables(
  db: D1Database,
  pluginIds: readonly string[],
  preloaded?: PreloadedPluginTablesData,
): Promise<Map<string, string[]>> {
  let registeredRows = preloaded?.registeredRows;
  let sqliteTables = preloaded?.sqliteTables;

  if (!registeredRows || !sqliteTables) {
    try {
      const [regRes, masterRes] = await db.batch([
        db.prepare("SELECT plugin_id, table_name FROM plugin_tables ORDER BY table_name ASC"),
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC"),
      ]);
      registeredRows ??= (regRes?.results ?? []) as Array<{
        plugin_id: string;
        table_name: string;
      }>;
      sqliteTables ??= ((masterRes?.results ?? []) as Array<{ name: string }>).map((r) => r.name);
    } catch {
      registeredRows ??= [];
      try {
        const masterRes = await db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
          .all<{ name: string }>();
        sqliteTables ??= (masterRes.results ?? []).map((r) => r.name);
      } catch {
        sqliteTables ??= [];
      }
    }
  }

  const byPlugin = new Map<string, Set<string>>();
  const ownerByTable = new Map<string, string>();
  const prefixOwners = new Map<string, string[]>();
  for (const id of pluginIds) {
    byPlugin.set(id, new Set<string>());
    const prefix = normalizePluginTablePrefix(id);
    const list = prefixOwners.get(prefix);
    if (list) list.push(id);
    else prefixOwners.set(prefix, [id]);
  }

  for (const row of registeredRows) {
    if (!CORE_HOST_TABLES.has(row.table_name) && SAFE_TABLE_IDENT_RE.test(row.table_name)) {
      ownerByTable.set(row.table_name, row.plugin_id);
      const set = byPlugin.get(row.plugin_id);
      if (set) set.add(row.table_name);
    }
  }

  // Fallback for legacy/unregistered tables: only assign an unowned sqlite_master table
  // to the single longest unambiguous plugin_<id>_ prefix.
  const sortedPrefixes = [...prefixOwners.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const name of sqliteTables) {
    if (CORE_HOST_TABLES.has(name) || !SAFE_TABLE_IDENT_RE.test(name)) continue;
    if (ownerByTable.has(name)) continue;
    const match = sortedPrefixes.find(([prefix]) => name.startsWith(prefix));
    if (match && match[1].length === 1) {
      byPlugin.get(match[1][0]!)?.add(name);
    }
  }

  const out = new Map<string, string[]>();
  for (const [id, set] of byPlugin) {
    out.set(id, [...set].sort());
  }
  return out;
}

export async function listOwnedPluginTables(db: D1Database, pluginId: string): Promise<string[]> {
  const out = new Set<string>();
  const ownedByOther = new Set<string>();
  const prefix = normalizePluginTablePrefix(pluginId);
  try {
    const registered = await db
      .prepare(
        "SELECT plugin_id, table_name FROM plugin_tables WHERE plugin_id = ? OR table_name LIKE ? ESCAPE '\\' ORDER BY table_name ASC",
      )
      .bind(pluginId, `${escapeLikePrefix(prefix)}%`)
      .all<{ plugin_id: string; table_name: string }>();
    for (const row of registered.results ?? []) {
      if (CORE_HOST_TABLES.has(row.table_name) || !SAFE_TABLE_IDENT_RE.test(row.table_name)) {
        continue;
      }
      if (row.plugin_id === pluginId) {
        out.add(row.table_name);
      } else {
        ownedByOther.add(row.table_name);
      }
    }
  } catch {
    // plugin_tables may not exist before migration 0006
  }

  try {
    const dynamic = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ESCAPE '\\' ORDER BY name ASC",
      )
      .bind(`${escapeLikePrefix(prefix)}%`)
      .all<{ name: string }>();
    for (const row of dynamic.results ?? []) {
      if (
        !CORE_HOST_TABLES.has(row.name) &&
        SAFE_TABLE_IDENT_RE.test(row.name) &&
        !ownedByOther.has(row.name)
      ) {
        out.add(row.name);
      }
    }
  } catch {
    // Ignore sqlite_master query issues
  }

  return [...out];
}

export * from "./plugin-storage-purge.ts";
