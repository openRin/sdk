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
              return { results: [{ table_name: "demo_locked" }] };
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
});
