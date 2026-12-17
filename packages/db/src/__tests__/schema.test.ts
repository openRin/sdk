import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  deleteRow,
  findMany,
  findOne,
  insertRow,
  prepInsert,
  prepUpdate,
  queryAll,
  sql,
  type TableName,
  type TableRow,
  updateRow,
} from "../index.ts";

function createTestD1(sqlite: Database): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() =>
        (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null,
      run: async () => {
        sqlite.prepare(query).run(...(bound as SQLQueryBindings[]));
        return { success: true, results: [], meta: {} };
      },
      all: async <T = unknown>() => ({
        success: true,
        results: sqlite.prepare(query).all(...(bound as SQLQueryBindings[])) as T[],
        meta: {},
      }),
      raw: async () => [],
    }) as unknown as D1PreparedStatement;

  return {
    prepare: (query: string) => wrapStmt(query),
    dump: async () => new ArrayBuffer(0),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) =>
      Promise.all(stmts.map((s) => s.all<T>())),
    exec: async (query: string) => {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
    withSession: () => createTestD1(sqlite),
  } as unknown as D1Database;
}

function setupMemoryDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(readFileSync(resolve(import.meta.dir, "../../migrations/0000_kernel.sql"), "utf8"));
  return { sqlite, db: createTestD1(sqlite) };
}

describe("@openrin/db kernel SQL migrations & Micro-DB framework", () => {
  test("kernel migrations execute cleanly and support CRUD helpers", async () => {
    const { db } = setupMemoryDb();
    const user = await insertRow(db, "users", {
      username: "admin",
      display_name: "Admin",
      role: "admin",
      status: "active",
    });
    expect(user.id).toBe(1);

    const fetched = await findOne(db, "users", { username: "admin" });
    expect(fetched?.display_name).toBe("Admin");

    await updateRow(db, "users", { display_name: "Root" }, { id: 1 });
    const updated = await findMany(db, "users", { where: { role: "admin" } });
    expect(updated[0]?.display_name).toBe("Root");

    const q = sql`SELECT username FROM users WHERE id IN ${sql.in([1])}`;
    const rows = await queryAll<{ username: string }>(db, q);
    expect(rows).toEqual([{ username: "admin" }]);

    await db.batch([
      prepInsert(db, "site_settings", {
        key: "site.name",
        value_json: JSON.stringify("Rin"),
        is_public: 1,
      }),
      prepUpdate(
        db,
        "site_settings",
        { value_json: JSON.stringify("OpenRin") },
        { key: "site.name" },
      ),
    ]);
    const setting = await findOne(db, "site_settings", { key: "site.name" });
    expect(setting?.value_json).toBe('"OpenRin"');

    await deleteRow(db, "site_settings", { key: "site.name" });
    expect(await findOne(db, "site_settings", { key: "site.name" })).toBeNull();

    const kernelTable: TableName = "plugin_kv";
    const typedUserRow: Pick<TableRow<"users">, "username" | "role"> = {
      username: user.username,
      role: user.role,
    };
    expect(kernelTable).toBe("plugin_kv");
    expect(typedUserRow.username).toBe("admin");
  });
});
