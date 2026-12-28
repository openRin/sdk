import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { createAuthRoutes } from "../server/auth.ts";
import { sanitizeUserAvatarUrl } from "../server/avatar-url.ts";
import { createUserRoutes } from "../server/users.ts";

function createTestDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      email TEXT,
      avatar_url TEXT,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'member',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE site_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      is_public INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO site_settings (key, value_json, is_public, updated_at)
    VALUES ('site.cache_epoch', '1', 1, '2026-01-01T00:00:00.000Z');
    INSERT INTO users (id, username, display_name, email, avatar_url, password_hash, role, status, created_at, updated_at)
    VALUES (1, 'admin', 'Admin', NULL, NULL, NULL, 'admin', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  `);

  const makeStmt = (query: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...next: unknown[]) => makeStmt(query, next),
      first: async <T = unknown>() =>
        (sqlite.prepare(query).get(...(params as SQLQueryBindings[])) as T | undefined) ?? null,
      all: async <T = unknown>() => ({
        results: sqlite.prepare(query).all(...(params as SQLQueryBindings[])) as T[],
        success: true,
        meta: {},
      }),
      run: async () => {
        const stmt = sqlite.prepare(query);
        if (/\bRETURNING\b/i.test(query)) {
          const results = stmt.all(...(params as SQLQueryBindings[]));
          return { results, success: true, meta: { changes: results.length } };
        }
        const info = stmt.run(...(params as SQLQueryBindings[]));
        return { results: [], success: true, meta: { changes: info.changes } };
      },
      raw: async () => [],
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare: (query: string) => makeStmt(query),
    batch: async (stmts: D1PreparedStatement[]) => Promise.all(stmts.map((s) => s.run())),
    exec: async (query: string) => {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
    withSession: () => db,
  } as unknown as D1Database;

  return { sqlite, db };
}

function createApp(db: D1Database) {
  const app = new Router<ServerEnv>();
  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.status as never);
    }
    return c.json({ error: { code: "INTERNAL", message: String(err) } }, 500);
  });
  app.use("*", async (c, next) => {
    c.set("db", db);
    c.set("rawDb", db);
    c.set("user", {
      id: 1,
      username: "admin",
      displayName: "Admin",
      email: null,
      avatarUrl: null,
      role: "admin",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    c.set("authMode", "cookie");
    return next();
  });
  app.route("/auth", createAuthRoutes());
  app.route("/users", createUserRoutes());
  return app;
}

describe("sanitizeUserAvatarUrl and auth/users avatar routes", () => {
  test("accepts safe root-relative paths and http(s) URLs and rejects unsafe inputs", () => {
    expect(sanitizeUserAvatarUrl("/blob/a.webp")).toBe("/blob/a.webp");
    expect(sanitizeUserAvatarUrl("/avatar.png")).toBe("/avatar.png");
    expect(sanitizeUserAvatarUrl("https://cdn.example/a.png")).toBe("https://cdn.example/a.png");
    expect(sanitizeUserAvatarUrl("http://cdn.example/a.png")).toBe("http://cdn.example/a.png");

    expect(sanitizeUserAvatarUrl("")).toBeNull();
    expect(sanitizeUserAvatarUrl("   ")).toBeNull();
    expect(sanitizeUserAvatarUrl("//evil.com/a.png")).toBeNull();
    expect(sanitizeUserAvatarUrl("/bad\\path.png")).toBeNull();
    expect(sanitizeUserAvatarUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeUserAvatarUrl("data:image/png;base64,AAA")).toBeNull();
    expect(sanitizeUserAvatarUrl("not-a-url")).toBeNull();
    expect(sanitizeUserAvatarUrl("/avatar.png\n")).toBe("/avatar.png");
    expect(sanitizeUserAvatarUrl("/ava\ntar.png")).toBeNull();
    expect(sanitizeUserAvatarUrl("/ava\x00tar.png")).toBeNull();
    expect(sanitizeUserAvatarUrl("/ava\x7ftar.png")).toBeNull();
    expect(AppError).toBeDefined();
  });

  test("PATCH /auth/profile accepts relative paths, http(s), empty clearing, and rejects unsafe values", async () => {
    const { sqlite, db } = createTestDb();
    const app = createApp(db);
    const env = { DB: db } as unknown as ServerEnv["Bindings"];

    const okValues = [
      ["/blob/a.webp", "/blob/a.webp"],
      ["/avatar.png", "/avatar.png"],
      ["https://cdn.example/a.png", "https://cdn.example/a.png"],
      ["", null],
    ] as const;

    for (const [input, expected] of okValues) {
      const res = await app.fetch(
        new Request("https://site.example/auth/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ avatarUrl: input }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { user: { avatarUrl: string | null } };
      expect(body.user.avatarUrl).toBe(expected);
    }

    const badValues = [
      "//evil.com/a.png",
      "/bad\\path.png",
      "javascript:alert(1)",
      "not-a-url",
      "/ava\x00tar.png",
    ];
    for (const avatarUrl of badValues) {
      const res = await app.fetch(
        new Request("https://site.example/auth/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ avatarUrl }),
        }),
        env,
      );
      expect(res.status).toBe(400);
    }

    sqlite.close();
  });

  test("PATCH /users/:id and POST /users accept relative paths and reject unsafe avatar URLs", async () => {
    const { sqlite, db } = createTestDb();
    const app = createApp(db);
    const env = { DB: db } as unknown as ServerEnv["Bindings"];

    const badCreate = await app.fetch(
      new Request("https://site.example/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "bob",
          displayName: "Bob",
          password: "password1234",
          role: "member",
          avatarUrl: "//evil.com/a.png",
        }),
      }),
      env,
    );
    expect(badCreate.status).toBe(400);

    const okCreate = await app.fetch(
      new Request("https://site.example/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "bob",
          displayName: "Bob",
          password: "password1234",
          role: "member",
          avatarUrl: "/images/bob.png",
        }),
      }),
      env,
    );
    expect(okCreate.status).toBe(201);
    const created = (await okCreate.json()) as { user: { id: number; avatarUrl: string | null } };
    expect(created.user.avatarUrl).toBe("/images/bob.png");

    for (const [avatarUrl, expected] of [
      ["/blob/a.webp", "/blob/a.webp"],
      ["/avatar.png", "/avatar.png"],
      ["https://cdn.example/a.png", "https://cdn.example/a.png"],
      ["", null],
    ] as const) {
      const res = await app.fetch(
        new Request(`https://site.example/users/${created.user.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ avatarUrl }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { user: { avatarUrl: string | null } };
      expect(body.user.avatarUrl).toBe(expected);
    }

    for (const avatarUrl of [
      "//evil.com/a.png",
      "/bad\\path.png",
      "javascript:alert(1)",
      "not-a-url",
      "/ava\x00tar.png",
    ]) {
      const res = await app.fetch(
        new Request(`https://site.example/users/${created.user.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ avatarUrl }),
        }),
        env,
      );
      expect(res.status).toBe(400);
    }

    sqlite.close();
  });
});
