import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { createTokenRoutes } from "../server/tokens.ts";
import { createUserRoutes } from "../server/users.ts";

function createPaginatedDb(rows: Array<Record<string, unknown>>) {
  const seenSql: string[] = [];
  return {
    seenSql,
    prepare(sql: string) {
      seenSql.push(sql);
      return {
        _sql: sql,
        _args: [] as unknown[],
        bind(...args: unknown[]) {
          this._args = args;
          return this;
        },
        async all<T>() {
          return { results: rows as T[] };
        },
      };
    },
    async batch(stmts: Array<{ _sql: string; _args: unknown[] }>) {
      return stmts.map((stmt) => {
        if (stmt._sql.includes("COUNT(*)")) {
          return { results: [{ total: rows.length }] };
        }
        const limit = Number(stmt._args[stmt._args.length - 2] ?? 20);
        const offset = Number(stmt._args[stmt._args.length - 1] ?? 0);
        return { results: rows.slice(offset, offset + limit) };
      });
    },
  };
}

describe("plugin-auth paginated list routes", () => {
  test("GET /v1/users supports limit, offset, and returns total", async () => {
    const users = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      username: `user${i + 1}`,
      display_name: `User ${i + 1}`,
      email: null,
      avatar_url: null,
      password_hash: "h",
      role: "member",
      status: "active",
      created_at: "2026-12-19T00:00:00.000Z",
      updated_at: "2026-12-19T00:00:00.000Z",
    }));
    const db = createPaginatedDb(users);
    const app = new Router<ServerEnv>();
    app.use("*", async (c, next) => {
      c.set("db", db as unknown as ServerEnv["Variables"]["db"]);
      c.set("user", {
        id: 1,
        role: "admin",
        permissions: ["users:manage"],
      } as unknown as ServerEnv["Variables"]["user"]);
      await next();
    });
    app.route("/", createUserRoutes());

    const res = await app.fetch(
      new Request("http://local/?limit=20&offset=20"),
      {} as ServerEnv["Bindings"],
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ id: number }>; total: number };
    expect(body.total).toBe(25);
    expect(body.items.map((u) => u.id)).toEqual([21, 22, 23, 24, 25]);
  });

  test("GET /v1/tokens supports limit, offset, and returns total", async () => {
    const tokens = Array.from({ length: 23 }, (_, i) => ({
      id: 23 - i,
      user_id: 1,
      name: `Token ${i + 1}`,
      token_hash: "hash",
      prefix: "rin_pat_abc",
      scopes_json: "[]",
      last_used_at: null,
      expires_at: null,
      created_at: "2026-12-19T00:00:00.000Z",
    }));
    const db = createPaginatedDb(tokens);
    const app = new Router<ServerEnv>();
    app.use("*", async (c, next) => {
      c.set("db", db as unknown as ServerEnv["Variables"]["db"]);
      c.set("user", {
        id: 1,
        role: "admin",
        permissions: ["tokens:manage"],
      } as unknown as ServerEnv["Variables"]["user"]);
      await next();
    });
    app.route("/", createTokenRoutes());

    const res = await app.fetch(
      new Request("http://local/?limit=10&offset=20"),
      {} as ServerEnv["Bindings"],
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ id: number }>; total: number };
    expect(body.total).toBe(23);
    expect(body.items).toHaveLength(3);
  });
});
