import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import { SETTING_KEYS } from "@openrin/core";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { ServerEnv } from "@openrin/server";
import { CACHE_SCOPE_HEADER } from "@openrin/server/cache-scope";
import { createUserRoutes } from "../server/users.ts";

function createTestD1() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  const makeStmt = (sql: string) => {
    let vals: unknown[] = [];
    const stmt = {
      bind(...v: unknown[]) {
        vals = v;
        return stmt;
      },
      async first<T = unknown>() {
        return (sqlite.prepare(sql).all(...(vals as []))[0] as T | undefined) ?? null;
      },
      async all<T = Record<string, unknown>>() {
        const trimmed = sql.trimStart().toUpperCase();
        const isDml = /^(INSERT|UPDATE|DELETE|REPLACE|WITH)\b/.test(trimmed);
        if (isDml && !/\bRETURNING\b/i.test(sql)) {
          const info = sqlite.prepare(sql).run(...(vals as []));
          return {
            results: [] as T[],
            success: true,
            meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) },
          };
        }
        return {
          results: sqlite.prepare(sql).all(...(vals as [])) as T[],
          success: true,
          meta: { changes: 0, last_row_id: 0 },
        };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...(vals as []));
        return { results: [], success: true, meta: { changes: info.changes } };
      },
    };
    return stmt;
  };
  const d1 = {
    prepare: makeStmt,
    async batch(stmts: Array<{ all: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
  };
  return { sqlite, d1: d1 as unknown as D1Database };
}

function setupUsersTestApp() {
  const { sqlite, d1 } = createTestD1();
  const now = "2026-12-20T00:00:00.000Z";
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, email, avatar_url, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(1, "admin", "Admin", "admin@example.com", null, "hash", "admin", "active", now, now);
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, email, avatar_url, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      2,
      "author",
      "Author Name",
      "author@example.com",
      "https://example.com/a.png",
      "hash",
      "author",
      "active",
      now,
      now,
    );
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, '1', 1, ?)",
    )
    .run(SETTING_KEYS.CACHE_EPOCH, now);

  const app = new Router<ServerEnv>();
  app.use("*", async (c, next) => {
    c.set("db", d1 as unknown as ServerEnv["Variables"]["db"]);
    c.set("rawDb", d1);
    c.set("user", {
      id: 1,
      username: "admin",
      displayName: "Admin",
      email: "admin@example.com",
      avatarUrl: null,
      role: "admin",
      status: "active",
      createdAt: now,
      permissions: ["users:manage"],
    } as unknown as ServerEnv["Variables"]["user"]);
    await next();
  });
  app.route("/users", createUserRoutes());

  return { app, sqlite, d1 };
}

describe("plugin-auth user update cache scope", () => {
  test("PATCH /users/:id emits X-Rin-Cache-Scope: full when displayName changes", async () => {
    const { app, sqlite } = setupUsersTestApp();

    const res = await app.fetch(
      new Request("http://local/users/2", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "Updated Author" }),
      }),
      {} as ServerEnv["Bindings"],
    );

    expect(res.status).toBe(200);
    expect(res.headers.get(CACHE_SCOPE_HEADER)).toBe("full");
    const body = (await res.json()) as {
      user: { displayName: string };
      cacheEpoch?: number;
    };
    expect(body.user.displayName).toBe("Updated Author");
    expect(body.cacheEpoch).toBe(2);

    const epochRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = ?")
      .get(SETTING_KEYS.CACHE_EPOCH) as { value_json: string };
    expect(epochRow.value_json).toBe("2");
  });

  test("PATCH /users/:id emits X-Rin-Cache-Scope: full when avatarUrl changes", async () => {
    const { app, sqlite } = setupUsersTestApp();

    const res = await app.fetch(
      new Request("http://local/users/2", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarUrl: "https://example.com/b.png" }),
      }),
      {} as ServerEnv["Bindings"],
    );

    expect(res.status).toBe(200);
    expect(res.headers.get(CACHE_SCOPE_HEADER)).toBe("full");
    const body = (await res.json()) as {
      user: { avatarUrl: string | null };
      cacheEpoch?: number;
    };
    expect(body.user.avatarUrl).toBe("https://example.com/b.png");
    expect(body.cacheEpoch).toBe(2);

    const epochRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = ?")
      .get(SETTING_KEYS.CACHE_EPOCH) as { value_json: string };
    expect(epochRow.value_json).toBe("2");
  });

  test("PATCH /users/:id emits X-Rin-Cache-Scope: none when only role, status, or non-public fields change", async () => {
    const { app, sqlite } = setupUsersTestApp();

    const res = await app.fetch(
      new Request("http://local/users/2", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "member",
          status: "disabled",
          email: "new-author@example.com",
        }),
      }),
      {} as ServerEnv["Bindings"],
    );

    expect(res.status).toBe(200);
    expect(res.headers.get(CACHE_SCOPE_HEADER)).toBe("none");
    const body = (await res.json()) as {
      user: { role: string; status: string; email: string | null };
      cacheEpoch?: number;
    };
    expect(body.user.role).toBe("member");
    expect(body.user.status).toBe("disabled");
    expect(body.user.email).toBe("new-author@example.com");
    expect(body.cacheEpoch).toBeUndefined();

    const epochRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = ?")
      .get(SETTING_KEYS.CACHE_EPOCH) as { value_json: string };
    expect(epochRow.value_json).toBe("1");
  });

  test("PATCH /users/:id emits X-Rin-Cache-Scope: none when displayName and avatarUrl are unchanged", async () => {
    const { app, sqlite } = setupUsersTestApp();

    const res = await app.fetch(
      new Request("http://local/users/2", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: "Author Name",
          avatarUrl: "https://example.com/a.png",
        }),
      }),
      {} as ServerEnv["Bindings"],
    );

    expect(res.status).toBe(200);
    expect(res.headers.get(CACHE_SCOPE_HEADER)).toBe("none");
    const body = (await res.json()) as { cacheEpoch?: number };
    expect(body.cacheEpoch).toBeUndefined();

    const epochRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = ?")
      .get(SETTING_KEYS.CACHE_EPOCH) as { value_json: string };
    expect(epochRow.value_json).toBe("1");
  });
});
