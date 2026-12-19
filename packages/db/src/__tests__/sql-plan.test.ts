import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { applyPendingMigrations } from "../migrations.ts";
import {
  computePrefixUpperBound,
  createPluginKvStore,
  purgePluginStorage,
} from "../plugin-storage.ts";

function createTestD1(sqlite: Database, onEvent?: (kind: string, sqls: string[]) => void) {
  const wrapStmt = (query: string, params: unknown[] = []): D1PreparedStatement => {
    const stmt = {
      bind: (...next: unknown[]) => wrapStmt(query, next),
      first: async <T = unknown>() => {
        onEvent?.("first", [query]);
        const row = sqlite.query(query).get(...(params as []));
        return (row as T | undefined) ?? null;
      },
      all: async <T = unknown>() => {
        onEvent?.("all", [query]);
        const results = sqlite.query(query).all(...(params as [])) as T[];
        return { success: true, results, meta: {} } as D1Result<T>;
      },
      run: async () => {
        onEvent?.("run", [query]);
        sqlite.query(query).run(...(params as []));
        return { success: true, results: [], meta: {} } as unknown as D1Result;
      },
    };
    return stmt as unknown as D1PreparedStatement;
  };
  return {
    prepare: (q: string) => wrapStmt(q),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      const inner: string[] = [];
      const results: D1Result<T>[] = [];
      for (const s of stmts) {
        const res = await s.all<T>();
        results.push(res);
      }
      onEvent?.("batch", inner);
      return results;
    },
  } as unknown as D1Database;
}

function explain(sqlite: Database, sql: string, params: unknown[] = []): string {
  const rows = sqlite.query(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as [])) as Array<{
    detail: string;
  }>;
  return rows.map((r) => r.detail).join(" | ");
}

describe("SQL indexes and EXPLAIN QUERY PLAN", () => {
  test("verifies covering/partial/unique indexes from 0002_perf_indexes.sql", async () => {
    const sqlite = new Database(":memory:");
    await applyPendingMigrations(createTestD1(sqlite));

    const indexes = sqlite
      .query("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all() as Array<{ name: string }>;
    const idxNames = new Set(indexes.map((i) => i.name));
    expect(idxNames.has("site_settings_public_idx")).toBe(true);
    expect(idxNames.has("sessions_expires_at_idx")).toBe(true);
    expect(idxNames.has("plugin_tables_table_name_unique")).toBe(true);
    expect(idxNames.has("oauth_user_provider_unique")).toBe(true);
    expect(idxNames.has("oauth_user_id_idx")).toBe(false);

    // 1. Covering partial index for SITE_SQL
    const sitePlan = explain(
      sqlite,
      "SELECT key, value_json FROM site_settings WHERE is_public = 1",
    );
    expect(sitePlan).toContain("USING COVERING INDEX site_settings_public_idx");

    // 2. Index for session expiration cleanup
    const sessPlan = explain(sqlite, "DELETE FROM sessions WHERE expires_at < ?", [
      "2026-01-01T00:00:00.000Z",
    ]);
    expect(sessPlan).toContain("sessions_expires_at_idx");

    // 3. Unique index for plugin_tables.table_name
    const ptPlan = explain(
      sqlite,
      "SELECT plugin_id FROM plugin_tables WHERE table_name = ? LIMIT 1",
      ["plugin_a_items"],
    );
    expect(ptPlan).toContain("plugin_tables_table_name_unique");
    sqlite
      .prepare("INSERT INTO plugin_tables (plugin_id, table_name) VALUES (?, ?)")
      .run("a", "tbl_1");
    expect(() =>
      sqlite
        .prepare("INSERT INTO plugin_tables (plugin_id, table_name) VALUES (?, ?)")
        .run("b", "tbl_1"),
    ).toThrow(/UNIQUE/);

    // 4. Composite unique index on oauth_accounts (user_id, provider)
    const oauthPlan = explain(
      sqlite,
      "SELECT id FROM oauth_accounts WHERE user_id = ? AND provider = ? LIMIT 1",
      [1, "github"],
    );
    expect(oauthPlan).toContain("oauth_user_provider_unique");
    const oauthListPlan = explain(
      sqlite,
      "SELECT provider FROM oauth_accounts WHERE user_id = ?",
      [1],
    );
    expect(oauthListPlan).toContain("oauth_user_provider_unique");
    sqlite
      .prepare("INSERT INTO users (id, username, display_name) VALUES (1, 'alice', 'Alice')")
      .run();
    sqlite
      .prepare(
        "INSERT INTO oauth_accounts (user_id, provider, provider_user_id) VALUES (1, 'github', 'gh_1')",
      )
      .run();
    expect(() =>
      sqlite
        .prepare(
          "INSERT INTO oauth_accounts (user_id, provider, provider_user_id) VALUES (1, 'github', 'gh_2')",
        )
        .run(),
    ).toThrow(/UNIQUE/);

    // 5. plugin_kv prefix range scan uses primary key B-tree
    const kvPlan = explain(
      sqlite,
      "SELECT key, value_json, updated_at FROM plugin_kv WHERE plugin_id = ? AND key >= ? AND key < ? ORDER BY key ASC",
      ["p1", "foo:", "foo;"],
    );
    expect(kvPlan).toContain("SEARCH plugin_kv USING INDEX sqlite_autoindex_plugin_kv_1");
    expect(kvPlan).toContain("key>?");
    expect(kvPlan).toContain("key<?");
  });

  test("computePrefixUpperBound handles empty, ASCII, LIKE specials, surrogates, 0xFFFF, and 0x10FFFF", () => {
    expect(computePrefixUpperBound("")).toBeNull();
    expect(computePrefixUpperBound("foo")).toBe("fop");
    expect(computePrefixUpperBound("a_b%")).toBe("a_b&");
    expect(computePrefixUpperBound("a\uFFFF")).toBe("a\u{10000}");
    expect(computePrefixUpperBound("a\uD7FF")).toBe("a\uE000");
    expect(computePrefixUpperBound("\u{10FFFF}")).toBeNull();
    expect(computePrefixUpperBound("a\u{10FFFF}")).toBe("b");
  });

  test("plugin_kv.list(prefix) uses case-sensitive range scan and preserves exact matches", async () => {
    const sqlite = new Database(":memory:");
    const seenSql: string[] = [];
    const db = createTestD1(sqlite, (_kind, sqls) => seenSql.push(...sqls));
    await applyPendingMigrations(db);

    const kv = createPluginKvStore(db, "demo");
    await kv.set("user:alice", { ok: true });
    await kv.set("user:bob", { ok: true });
    await kv.set("USER:upper", { ok: false });
    await kv.set("a_b%1", 1);
    await kv.set("axb%1", 2);
    await kv.set("end\uFFFFx", 3);
    await kv.set("end\u{10000}", 4);
    await kv.set("max\u{10FFFF}", 5);
    await kv.set("max\u{10FFFF}tail", 6);

    seenSql.length = 0;
    const users = await kv.list("user:");
    expect(users.map((r) => r.key)).toEqual(["user:alice", "user:bob"]);
    expect(seenSql[0]).not.toContain("LIKE");
    expect(seenSql[0]).toContain("key >= ? AND key < ?");

    expect((await kv.list("a_b%")).map((r) => r.key)).toEqual(["a_b%1"]);
    expect((await kv.list("end\uFFFF")).map((r) => r.key)).toEqual(["end\uFFFFx"]);
    expect((await kv.list("max\u{10FFFF}")).map((r) => r.key)).toEqual([
      "max\u{10FFFF}",
      "max\u{10FFFF}tail",
    ]);
    expect((await kv.list("")).length).toBe(9);
  });

  test("purgePluginStorage batches plugin_kv, plugin_tables, and d1_migrations deletes into 1 batch", async () => {
    const sqlite = new Database(":memory:");
    const events: string[] = [];
    const base = createTestD1(sqlite, (kind) => events.push(kind));
    let batchCount = 0;
    let lastBatchLen = 0;
    const db = {
      prepare: (q: string) => base.prepare(q),
      batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
        batchCount += 1;
        lastBatchLen = stmts.length;
        return base.batch<T>(stmts);
      },
    } as unknown as D1Database;

    await applyPendingMigrations(db);
    sqlite
      .prepare("INSERT INTO plugin_kv (plugin_id, key, value_json) VALUES (?, ?, ?)")
      .run("orphan", "k1", "1");
    sqlite
      .prepare("INSERT INTO plugin_kv (plugin_id, key, value_json) VALUES (?, ?, ?)")
      .run("orphan", "k2", "2");
    sqlite
      .prepare("INSERT INTO plugin_tables (plugin_id, table_name) VALUES (?, ?)")
      .run("orphan", "plugin_orphan_data");
    sqlite.prepare("CREATE TABLE plugin_orphan_data (id INTEGER PRIMARY KEY)").run();
    sqlite
      .prepare("INSERT INTO d1_migrations (name) VALUES (?)")
      .run("plugin:orphan:0001_init.sql");

    batchCount = 0;
    lastBatchLen = 0;
    const result = await purgePluginStorage(db, "orphan");
    expect(result.droppedTables).toEqual(["plugin_orphan_data"]);
    expect(result.deletedKvRows).toBe(2);
    expect(result.clearedMigrations).toBe(1);
    expect(batchCount).toBe(1);
    expect(lastBatchLen).toBe(3);
  });

  test("purgePluginStorage returns deletedKvRows === 1 when d1_migrations is missing on a non-transactional mock", async () => {
    const sqlite = new Database(":memory:");
    const db = createTestD1(sqlite);
    sqlite.exec(`
      CREATE TABLE plugin_kv (
        plugin_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        PRIMARY KEY (plugin_id, key)
      );
      CREATE TABLE plugin_tables (
        plugin_id TEXT NOT NULL,
        table_name TEXT NOT NULL
      );
    `);
    sqlite
      .prepare("INSERT INTO plugin_kv (plugin_id, key, value_json) VALUES (?, ?, ?)")
      .run("orphan", "k1", "1");

    const result = await purgePluginStorage(db, "orphan");
    expect(result.deletedKvRows).toBe(1);
    expect(result.clearedMigrations).toBe(0);
    expect(result.droppedTables).toEqual([]);
  });
});
