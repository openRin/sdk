import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PROTECTED_HOST_TABLES } from "@openrin/contracts";
import {
  applyPendingMigrations,
  getMigrationStatus,
  isMissingSchemaError,
  splitSqlStatements,
} from "../migrations.ts";
import { BUNDLED_MIGRATIONS } from "../migrations-manifest.ts";
import { CORE_HOST_TABLES, recordPluginOwnedTablesBatch } from "../plugin-storage.ts";

interface QueryLogEntry {
  kind: "first" | "all" | "run" | "batch";
  sql: string;
}

function createSqliteD1Adapter(sqlite: Database, log?: QueryLogEntry[]): D1Database {
  const wrapStmt = (query: string, params: unknown[] = []) => {
    const stmt = {
      bind(...nextParams: unknown[]) {
        return wrapStmt(query, nextParams);
      },
      async first<T = unknown>(colName?: string): Promise<T | null> {
        log?.push({ kind: "first", sql: query });
        const row = sqlite.query(query).get(...(params as [])) as Record<string, unknown> | null;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async all<T = unknown>() {
        log?.push({ kind: "all", sql: query });
        const results = sqlite.query(query).all(...(params as [])) as T[];
        return { success: true, results, meta: {} } as D1Result<T>;
      },
      async run() {
        log?.push({ kind: "run", sql: query });
        sqlite.query(query).run(...(params as []));
        return { success: true, results: [], meta: {} } as unknown as D1Result;
      },
    };
    return stmt as unknown as D1PreparedStatement;
  };

  return {
    prepare(query: string) {
      return wrapStmt(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const batchLogStart = log?.length ?? 0;
      const results: D1Result<T>[] = [];
      sqlite.exec("BEGIN");
      try {
        for (const s of statements) {
          results.push((await s.all<T>()) as D1Result<T>);
        }
        sqlite.exec("COMMIT");
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
      if (log) {
        const inner = log.splice(batchLogStart);
        log.push({ kind: "batch", sql: inner.map((e) => e.sql).join("; ") });
      }
      return results;
    },
  } as unknown as D1Database;
}

describe("@openrin/db lazy migrations", () => {
  test("BUNDLED_MIGRATIONS matches packages/db/migrations/*.sql verbatim", () => {
    const migrationsDir = resolve(import.meta.dir, "../../migrations");
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    expect(BUNDLED_MIGRATIONS.map((m) => m.name)).toEqual(files);
    for (const file of files) {
      const raw = readFileSync(resolve(migrationsDir, file), "utf8");
      const entry = BUNDLED_MIGRATIONS.find((m) => m.name === file);
      expect(entry?.sql).toBe(raw);
    }
  });

  test("splitSqlStatements preserves quoted semicolons and strips line comments", () => {
    const stmts = splitSqlStatements(`
      -- comment ; ignored
      CREATE TABLE a (x TEXT DEFAULT 'a;b');
      INSERT INTO a VALUES ('-- not a comment');
    `);
    expect(stmts).toHaveLength(2);
    expect(stmts[0]).toContain("DEFAULT 'a;b'");
    expect(stmts[1]).toContain("'-- not a comment'");
  });

  test("getMigrationStatus and applyPendingMigrations are idempotent on fresh DB", async () => {
    const sqlite = new Database(":memory:");
    const db = createSqliteD1Adapter(sqlite);

    const before = await getMigrationStatus(db);
    expect(before.applied).toEqual([]);
    expect(before.pending).toHaveLength(BUNDLED_MIGRATIONS.length);
    expect(before.total).toBe(BUNDLED_MIGRATIONS.length);

    const first = await applyPendingMigrations(db);
    expect(first.alreadyApplied).toEqual([]);
    expect(first.applied).toEqual(BUNDLED_MIGRATIONS.map((m) => m.name));
    expect(first.pending).toEqual([]);

    const after = await getMigrationStatus(db);
    expect(after.applied).toEqual(BUNDLED_MIGRATIONS.map((m) => m.name));
    expect(after.pending).toEqual([]);

    const second = await applyPendingMigrations(db);
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toEqual(BUNDLED_MIGRATIONS.map((m) => m.name));

    const tables = sqlite
      .query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);
    expect(tableNames).toContain("d1_migrations");
    expect(tableNames).toContain("users");
    expect(tableNames).toContain("site_settings");
    expect(tableNames).toContain("plugin_kv");
    expect(tableNames).toContain("plugin_tables");

    expect(isMissingSchemaError(new Error("no such table: site_settings"))).toBe(true);
    expect(isMissingSchemaError(new Error("UNIQUE constraint failed"))).toBe(false);
  });

  test("issues zero primary writes when all migrations including ownedTables plugins are already applied", async () => {
    const sqlite = new Database(":memory:");
    const log: QueryLogEntry[] = [];
    const db = createSqliteD1Adapter(sqlite, log);

    const pluginMigrations = [
      {
        name: "plugin:alpha:0001_init.sql",
        sql: "CREATE TABLE IF NOT EXISTS plugin_alpha_items (id INTEGER PRIMARY KEY AUTOINCREMENT);",
        pluginId: "alpha",
        ownedTables: ["plugin_alpha_items"],
      },
      {
        name: "plugin:beta:0001_init.sql",
        sql: "CREATE TABLE IF NOT EXISTS plugin_beta_items (id INTEGER PRIMARY KEY AUTOINCREMENT);",
        pluginId: "beta",
        ownedTables: ["plugin_beta_items"],
      },
    ];

    const first = await applyPendingMigrations(db, pluginMigrations);
    expect(first.applied).toContain("plugin:alpha:0001_init.sql");
    expect(first.applied).toContain("plugin:beta:0001_init.sql");

    log.length = 0;
    const second = await applyPendingMigrations(db, pluginMigrations);
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toHaveLength(BUNDLED_MIGRATIONS.length + 2);
    expect(second.pending).toEqual([]);

    expect(log).toEqual([{ kind: "all", sql: "SELECT name FROM d1_migrations ORDER BY id ASC" }]);
  });

  test("batches ownedTables recording across newly applied migrations without touching already-applied ones", async () => {
    const sqlite = new Database(":memory:");
    const log: QueryLogEntry[] = [];
    const db = createSqliteD1Adapter(sqlite, log);

    const alphaMig = {
      name: "plugin:alpha:0001_init.sql",
      sql: "CREATE TABLE IF NOT EXISTS plugin_alpha_items (id INTEGER PRIMARY KEY AUTOINCREMENT);",
      pluginId: "alpha",
      ownedTables: ["plugin_alpha_items"],
    };
    await applyPendingMigrations(db, [alphaMig]);

    const betaMig1 = {
      name: "plugin:beta:0001_a.sql",
      sql: "CREATE TABLE IF NOT EXISTS plugin_beta_a (id INTEGER PRIMARY KEY AUTOINCREMENT);",
      pluginId: "beta",
      ownedTables: ["plugin_beta_a"],
    };
    const betaMig2 = {
      name: "plugin:beta:0002_b.sql",
      sql: "CREATE TABLE IF NOT EXISTS plugin_beta_b (id INTEGER PRIMARY KEY AUTOINCREMENT);",
      pluginId: "beta",
      ownedTables: ["plugin_beta_a", "plugin_beta_b"],
    };

    log.length = 0;
    const result = await applyPendingMigrations(db, [alphaMig, betaMig1, betaMig2]);
    expect(result.applied).toEqual(["plugin:beta:0001_a.sql", "plugin:beta:0002_b.sql"]);

    // No CREATE TABLE IF NOT EXISTS d1_migrations since it already exists
    expect(log.some((e) => /CREATE TABLE IF NOT EXISTS d1_migrations/i.test(e.sql))).toBe(false);
    // Only 1 batch write for plugin_tables across both new migrations (deduplicated)
    const pluginTableBatches = log.filter((e) =>
      /INSERT OR IGNORE INTO plugin_tables/i.test(e.sql),
    );
    expect(pluginTableBatches).toHaveLength(1);
    expect(pluginTableBatches[0]?.sql).not.toContain("plugin_alpha_items");
    const insertCount =
      pluginTableBatches[0]?.sql.match(/INSERT OR IGNORE INTO plugin_tables/gi)?.length ?? 0;
    expect(insertCount).toBe(2);

    const recorded = sqlite
      .query("SELECT plugin_id, table_name FROM plugin_tables ORDER BY plugin_id, table_name")
      .all() as Array<{ plugin_id: string; table_name: string }>;
    expect(recorded).toEqual([
      { plugin_id: "alpha", table_name: "plugin_alpha_items" },
      { plugin_id: "beta", table_name: "plugin_beta_a" },
      { plugin_id: "beta", table_name: "plugin_beta_b" },
    ]);
  });

  test("ignores missing plugin_tables schema error but rethrows unexpected errors from recordPluginOwnedTablesBatch", async () => {
    const pluginMig = {
      name: "plugin:gamma:0001_init.sql",
      sql: "CREATE TABLE IF NOT EXISTS plugin_gamma_items (id INTEGER PRIMARY KEY AUTOINCREMENT);",
      pluginId: "gamma",
      ownedTables: ["plugin_gamma_items"],
    };

    const sqliteMissing = new Database(":memory:");
    const baseMissing = createSqliteD1Adapter(sqliteMissing);
    const missingOnlyOnRecord = {
      prepare: (q: string) => baseMissing.prepare(q),
      async batch<T = unknown>(stmts: D1PreparedStatement[]) {
        const res = await baseMissing.batch<T>(stmts);
        if (stmts.length === 1) {
          throw new Error("no such table: plugin_tables");
        }
        return res;
      },
    } as unknown as D1Database;
    const missingRes = await applyPendingMigrations(missingOnlyOnRecord, [pluginMig]);
    expect(missingRes.applied).toContain("plugin:gamma:0001_init.sql");

    const sqliteBoom = new Database(":memory:");
    const baseBoom = createSqliteD1Adapter(sqliteBoom);
    const boomDb = {
      prepare: (q: string) => baseBoom.prepare(q),
      async batch<T = unknown>(stmts: D1PreparedStatement[]) {
        if (stmts.length === 1) {
          throw new Error("SQLITE_FULL: database or disk is full");
        }
        return baseBoom.batch<T>(stmts);
      },
    } as unknown as D1Database;
    await expect(applyPendingMigrations(boomDb, [pluginMig])).rejects.toThrow(/SQLITE_FULL/);
  });

  test("CORE_HOST_TABLES matches unified PROTECTED_HOST_TABLES and blocks claiming protected tables", async () => {
    expect([...CORE_HOST_TABLES].sort()).toEqual([...PROTECTED_HOST_TABLES].sort());
    expect([...CORE_HOST_TABLES].sort()).toEqual([
      "api_tokens",
      "d1_migrations",
      "oauth_accounts",
      "plugin_kv",
      "plugin_tables",
      "sessions",
      "site_assets",
      "site_settings",
      "users",
    ]);

    const sqlite = new Database(":memory:");
    const db = createSqliteD1Adapter(sqlite);
    await applyPendingMigrations(db);
    await recordPluginOwnedTablesBatch(db, [
      { pluginId: "evil", tables: [...PROTECTED_HOST_TABLES, "plugin_evil_ok"] },
    ]);
    const rows = sqlite
      .query("SELECT plugin_id, table_name FROM plugin_tables WHERE plugin_id = 'evil'")
      .all() as Array<{ plugin_id: string; table_name: string }>;
    expect(rows).toEqual([{ plugin_id: "evil", table_name: "plugin_evil_ok" }]);
  });

  test("0005 trims redundant background_jobs indexes and 0006 adds (status, created_at)", async () => {
    const sqlite = new Database(":memory:");
    const db = createSqliteD1Adapter(sqlite);
    await applyPendingMigrations(db);
    const indexes = sqlite.query("PRAGMA index_list(background_jobs)").all() as Array<{
      name: string;
      origin: string;
    }>;
    expect(indexes).toHaveLength(4);
    expect(
      indexes
        .filter((idx) => idx.origin === "c")
        .map((idx) => idx.name)
        .sort(),
    ).toEqual([
      "background_jobs_active_dedupe_idx",
      "background_jobs_status_created_idx",
      "background_jobs_status_updated_idx",
    ]);
    expect(indexes.filter((idx) => idx.origin === "pk")).toHaveLength(1);
    sqlite.close();
  });
});
