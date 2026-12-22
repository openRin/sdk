import { describe, expect, test } from "bun:test";
import {
  inspectPluginData,
  listOrphanedPluginIds,
  purgePluginStorage,
} from "../plugin-storage-purge.ts";

function makeDb(handlers: {
  prepare: (sql: string) => {
    bind: (...args: unknown[]) => unknown;
    all: () => Promise<{ results: unknown[] }>;
    first: () => Promise<unknown>;
    run: () => Promise<unknown>;
  };
  batch: (stmts: unknown[]) => Promise<Array<{ results: unknown[] }>>;
}): D1Database {
  return handlers as unknown as D1Database;
}

describe("plugin-storage-purge error propagation", () => {
  test("listOrphanedPluginIds ignores missing tables but rethrows transient D1 errors", async () => {
    const missingDb = makeDb({
      prepare: () => ({
        bind() {
          return this;
        },
        all: async () => {
          throw new Error("no such table: plugin_tables");
        },
        first: async () => {
          throw new Error("no such table: plugin_tables");
        },
        run: async () => {
          throw new Error("no such table: plugin_tables");
        },
      }),
      batch: async () => {
        throw new Error("no such table: plugin_tables");
      },
    });
    expect(await listOrphanedPluginIds(missingDb, new Set(), ["orphan-cfg"])).toEqual([
      "orphan-cfg",
    ]);

    const flakyDb = makeDb({
      prepare: () => ({
        bind() {
          return this;
        },
        all: async () => {
          throw new Error("D1_ERROR: network timeout");
        },
        first: async () => {
          throw new Error("D1_ERROR: network timeout");
        },
        run: async () => {
          throw new Error("D1_ERROR: network timeout");
        },
      }),
      batch: async () => {
        throw new Error("D1_ERROR: network timeout");
      },
    });
    await expect(listOrphanedPluginIds(flakyDb, new Set(), [])).rejects.toThrow("network timeout");
  });

  test("inspectPluginData rethrows non-missing-table errors", async () => {
    const flakyDb = makeDb({
      prepare: () => ({
        bind() {
          return this;
        },
        all: async () => ({ results: [] }),
        first: async () => null,
        run: async () => ({}),
      }),
      batch: async () => {
        throw new Error("D1_ERROR: database overloaded");
      },
    });
    await expect(inspectPluginData(flakyDb, "demo", false, ["demo_items"])).rejects.toThrow(
      "database overloaded",
    );
  });

  test("purgePluginStorage reports failedTables when DROP TABLE cannot progress", async () => {
    const warnCalls: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnCalls.push(args);
    };
    try {
      const db = makeDb({
        prepare: (sql) => ({
          bind() {
            return this;
          },
          all: async () => {
            if (sql.includes("plugin_tables")) {
              return { results: [{ plugin_id: "demo", table_name: "demo_locked" }] };
            }
            return { results: [] };
          },
          first: async () => null,
          run: async () => {
            if (sql.startsWith("DROP TABLE")) {
              throw new Error("FOREIGN KEY constraint failed");
            }
            return {};
          },
        }),
        batch: async () => [{ results: [] }, { results: [] }, { results: [] }],
      });
      const res = await purgePluginStorage(db, "demo");
      expect(res.droppedTables).toEqual([]);
      expect(res.failedTables).toEqual(["demo_locked"]);
      expect(warnCalls.length).toBeGreaterThanOrEqual(1);
    } finally {
      console.warn = origWarn;
    }
  });

  test("purgePluginStorage preserves plugin_tables and d1_migrations for failedTables", async () => {
    const executedSql: string[] = [];
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const db = makeDb({
        prepare: (sql) => {
          const bound: unknown[] = [];
          return {
            bind(...args: unknown[]) {
              bound.push(...args);
              return this;
            },
            all: async () => {
              if (sql.includes("plugin_tables")) {
                return {
                  results: [
                    { plugin_id: "demo", table_name: "demo_dropped" },
                    { plugin_id: "demo", table_name: "demo_locked" },
                  ],
                };
              }
              return { results: [] };
            },
            first: async () => null,
            run: async () => {
              executedSql.push(`${sql} :: ${JSON.stringify(bound)}`);
              if (sql.startsWith('DROP TABLE IF EXISTS "demo_locked"')) {
                throw new Error("FOREIGN KEY constraint failed");
              }
              return {};
            },
          };
        },
        batch: async (stmts: unknown[]) => {
          for (const stmt of stmts as Array<{ run: () => Promise<unknown> }>) {
            await stmt.run();
          }
          return stmts.map(() => ({ results: [] }));
        },
      });
      const res = await purgePluginStorage(db, "demo");
      expect(res.droppedTables).toEqual(["demo_dropped"]);
      expect(res.failedTables).toEqual(["demo_locked"]);
      expect(res.clearedMigrations).toBe(0);
      expect(executedSql.some((s) => s.includes("DELETE FROM d1_migrations"))).toBe(false);
      expect(
        executedSql.some(
          (s) => s.includes("DELETE FROM plugin_tables") && s.includes("demo_dropped"),
        ),
      ).toBe(true);
      expect(
        executedSql.some(
          (s) => s.includes("DELETE FROM plugin_tables") && s.includes("demo_locked"),
        ),
      ).toBe(false);
    } finally {
      console.warn = origWarn;
    }
  });

  test("listOwnedPluginTables and listAllOwnedPluginTables never match overlapping prefixes", async () => {
    const { listAllOwnedPluginTables, listOwnedPluginTables } = await import(
      "../plugin-storage.ts"
    );
    const allRegistered = [
      { plugin_id: "foo", table_name: "plugin_foo_items" },
      { plugin_id: "foo-bar", table_name: "plugin_foo_bar_items" },
    ];
    const db = makeDb({
      prepare: (sql) => {
        const bound: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            bound.push(...args);
            return this;
          },
          all: async () => {
            if (sql.includes("sqlite_master")) {
              const likePrefix = String(bound[0] ?? "")
                .replace(/%$/, "")
                .replace(/\\_/g, "_");
              return {
                results: [{ name: "plugin_foo_items" }, { name: "plugin_foo_bar_items" }].filter(
                  (r) => !likePrefix || r.name.startsWith(likePrefix),
                ),
              };
            }
            if (sql.includes("WHERE plugin_id = ? OR table_name LIKE ?")) {
              const pid = String(bound[0]);
              const likePrefix = String(bound[1]).replace(/%$/, "").replace(/\\_/g, "_");
              return {
                results: allRegistered.filter(
                  (r) => r.plugin_id === pid || r.table_name.startsWith(likePrefix),
                ),
              };
            }
            return { results: allRegistered };
          },
          first: async () => null,
          run: async () => ({}),
        };
      },
      batch: async (stmts: unknown[]) =>
        Promise.all(
          (stmts as Array<{ all: () => Promise<{ results: unknown[] }> }>).map((s) => s.all()),
        ),
    });

    expect(await listOwnedPluginTables(db, "foo")).toEqual(["plugin_foo_items"]);
    expect(await listOwnedPluginTables(db, "foo-bar")).toEqual(["plugin_foo_bar_items"]);
    const all = await listAllOwnedPluginTables(db, ["foo", "foo-bar"]);
    expect(all.get("foo")).toEqual(["plugin_foo_items"]);
    expect(all.get("foo-bar")).toEqual(["plugin_foo_bar_items"]);
    // Even with unregistered sqliteTables passed via preloaded, overlapping prefix tables owned by another plugin are never claimed
    const preloaded = await listAllOwnedPluginTables(db, ["foo", "foo-bar"], {
      registeredRows: [{ plugin_id: "foo", table_name: "plugin_foo_items" }],
      sqliteTables: ["plugin_foo_items", "plugin_foo_bar_items", "plugin_foo_legacy"],
    });
    expect(preloaded.get("foo")).toEqual(["plugin_foo_items", "plugin_foo_legacy"]);
    expect(preloaded.get("foo-bar")).toEqual(["plugin_foo_bar_items"]);
    // When another plugin explicitly owns plugin_foo_bar_items in plugin_tables, foo cannot claim it even if foo-bar isn't passed
    const ownedByOther = await listAllOwnedPluginTables(db, ["foo"], {
      registeredRows: [
        { plugin_id: "foo", table_name: "plugin_foo_items" },
        { plugin_id: "foo-bar", table_name: "plugin_foo_bar_items" },
      ],
      sqliteTables: ["plugin_foo_items", "plugin_foo_bar_items"],
    });
    expect(ownedByOther.get("foo")).toEqual(["plugin_foo_items"]);
  });
});
