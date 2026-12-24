import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { authServerPlugin } from "../server.ts";

function setupCronDb() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  let writes = 0;
  const db: D1Database = {
    prepare(query: string) {
      const isWrite = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(query);
      const wrap = (params: unknown[] = []): D1PreparedStatement =>
        ({
          bind: (...next: unknown[]) => wrap(next),
          first: async <T = unknown>() =>
            (sqlite.prepare(query).get(...(params as SQLQueryBindings[])) as T | undefined) ?? null,
          all: async <T = unknown>() => ({
            success: true,
            results: sqlite.prepare(query).all(...(params as SQLQueryBindings[])) as T[],
            meta: {},
          }),
          run: async () => {
            if (isWrite) writes += 1;
            const res = sqlite.prepare(query).run(...(params as SQLQueryBindings[]));
            return { success: true, results: [], meta: { changes: res.changes } };
          },
        }) as unknown as D1PreparedStatement;
      return wrap();
    },
  } as unknown as D1Database;

  return { sqlite, db, getWrites: () => writes };
}

function getPruneSessionsHandler(): (cCtx: { db: unknown }) => Promise<void> {
  let handler: ((cCtx: { db: unknown }) => Promise<void>) | undefined;
  const fakeRouter = { lazy: () => () => {} };
  const fakeAuth = {};
  const fakeCron = {
    register(name: string, fn: (cCtx: { db: unknown }) => Promise<void>) {
      if (name === "auth:prune-sessions") handler = fn;
      return () => {};
    },
  };
  const ctx: {
    require: (name: string) => unknown;
    onDispose: () => void;
    inject: (_deps: string[], fn: (c: unknown) => void) => void;
  } = {
    require(name: string) {
      if (name === "router") return fakeRouter;
      if (name === "auth") return fakeAuth;
      if (name === "cron") return fakeCron;
      throw new Error(`Unexpected service ${name}`);
    },
    onDispose() {},
    inject(_deps: string[], fn: (c: unknown) => void) {
      fn(ctx);
    },
  };
  authServerPlugin.apply(ctx as never, {} as never);
  if (!handler) throw new Error("auth:prune-sessions cron handler not registered");
  return handler;
}

describe("auth:prune-sessions cron", () => {
  test("performs 0 D1 writes when no expired sessions exist and deletes expired rows when present", async () => {
    const { sqlite, db, getWrites } = setupCronDb();
    const handler = getPruneSessionsHandler();

    sqlite
      .prepare("INSERT INTO users (id, username, display_name) VALUES (1, 'alice', 'Alice')")
      .run();
    sqlite
      .prepare(
        "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('active', 1, 'h-active', '2999-01-01T00:00:00.000Z')",
      )
      .run();

    await handler({ db });
    expect(getWrites()).toBe(0);

    sqlite
      .prepare(
        "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('expired', 1, 'h-expired', '2020-01-01T00:00:00.000Z')",
      )
      .run();
    await handler({ db });
    expect(getWrites()).toBe(1);
    const remaining = sqlite.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>;
    expect(remaining).toEqual([{ id: "active" }]);
  });

  test("logs warnings for D1 readonly/quota and non-quota errors without throwing", async () => {
    const handler = getPruneSessionsHandler();
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      const readonlyDb = {
        prepare: () => ({
          bind: function () {
            return this;
          },
          first: async () => ({ hit: 1 }),
          run: async () => {
            throw new Error("SQLITE_READONLY: attempt to write a readonly database");
          },
        }),
      };
      await handler({ db: readonlyDb });
      expect(String(warnings[0]?.[0])).toContain("Skipping expired session prune");

      const otherDb = {
        prepare: () => ({
          bind: function () {
            return this;
          },
          first: async () => {
            throw new Error("D1_ERROR: unexpected internal failure");
          },
        }),
      };
      await handler({ db: otherDb });
      expect(String(warnings[1]?.[0])).toContain("Failed to prune expired sessions");
    } finally {
      console.warn = origWarn;
    }
  });
});
