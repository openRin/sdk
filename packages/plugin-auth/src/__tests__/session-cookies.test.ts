import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { type CreateApiAppOptions, createApiApp } from "@openrin/server";
import {
  LOGGED_IN_HINT_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
} from "@openrin/server/auth";
import { hashPassword } from "@openrin/server/crypto";
import { invalidateSetupInitializedCache } from "../server/setup.ts";
import { authServerPlugin } from "../server.ts";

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
    async exec(query: string) {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    withSession() {
      return {
        prepare: makeStmt,
        batch: d1.batch,
        getBookmark: () => "bm-test",
      };
    },
  };
  return { sqlite, d1: d1 as unknown as D1Database };
}

function createAuthApp(extraPlugins: NonNullable<CreateApiAppOptions["plugins"]> = []) {
  return createApiApp({
    plugins: [
      {
        id: "auth",
        defaultEnabled: true,
        manifest: {
          id: "auth",
          name: "Auth",
          description: "",
          defaultEnabled: true,
          slots: [],
          locked: true,
        },
        load: () => authServerPlugin,
      },
      ...extraPlugins,
    ],
  });
}

describe("auth session cookies (rin_session + non-HttpOnly rin_logged_in hint)", () => {
  test("password login sets HttpOnly rin_session + non-HttpOnly rin_logged_in=1 and logout clears both", async () => {
    const { sqlite, d1 } = createTestD1();
    const now = "2026-12-18T00:00:00.000Z";
    const passHash = await hashPassword("secret-pass-123");
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, status, created_at, updated_at) VALUES (1, 'alice', 'alice@example.com', ?, 'admin', 'Alice', 'active', ?, ?)",
      )
      .run(passHash, now, now);

    const app = createAuthApp();
    const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

    // HTTPS login sets Secure on both cookies
    const loginRes = await app.fetch(
      new Request("https://blog.example/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "secret-pass-123", mode: "cookie" }),
      }),
      env as never,
    );
    expect(loginRes.status).toBe(200);
    const setCookies = loginRes.headers.getSetCookie();
    const sessionHeader = setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    const hintHeader = setCookies.find((c) => c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=`));

    expect(sessionHeader).toBeDefined();
    expect(sessionHeader).toContain("HttpOnly");
    expect(sessionHeader).toContain("Secure");
    expect(sessionHeader).toContain("Path=/");
    expect(sessionHeader).toContain("SameSite=Lax");
    expect(sessionHeader).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);

    expect(hintHeader).toBeDefined();
    expect(hintHeader).toStartWith(`${LOGGED_IN_HINT_COOKIE_NAME}=1;`);
    expect(hintHeader).not.toContain("HttpOnly");
    expect(hintHeader).toContain("Secure");
    expect(hintHeader).toContain("Path=/");
    expect(hintHeader).toContain("SameSite=Lax");
    expect(hintHeader).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);

    const sessionCookiePair = sessionHeader!.split(";")[0]!;

    // Logout clears both rin_session and rin_logged_in
    const logoutRes = await app.fetch(
      new Request("https://blog.example/v1/auth/logout", {
        method: "POST",
        headers: { Cookie: `${sessionCookiePair}; ${LOGGED_IN_HINT_COOKIE_NAME}=1` },
      }),
      env as never,
    );
    expect(logoutRes.status).toBe(200);
    const clearCookies = logoutRes.headers.getSetCookie();
    const clearSession = clearCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    const clearHint = clearCookies.find((c) => c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=`));

    expect(clearSession).toBeDefined();
    expect(clearSession).toContain("Max-Age=0");
    expect(clearSession).toContain("HttpOnly");
    expect(clearSession).toContain("Secure");
    expect(clearSession).toContain("SameSite=Lax");

    expect(clearHint).toBeDefined();
    expect(clearHint).toStartWith(`${LOGGED_IN_HINT_COOKIE_NAME}=;`);
    expect(clearHint).toContain("Max-Age=0");
    expect(clearHint).not.toContain("HttpOnly");
    expect(clearHint).toContain("Secure");
    expect(clearHint).toContain("SameSite=Lax");

    // Reusing the revoked cookie on /v1/auth/me returns 401 and clears both cookies
    const staleRes = await app.fetch(
      new Request("https://blog.example/v1/auth/me", {
        headers: { Cookie: `${sessionCookiePair}; ${LOGGED_IN_HINT_COOKIE_NAME}=1` },
      }),
      env as never,
    );
    expect(staleRes.status).toBe(401);
    const staleClear = staleRes.headers.getSetCookie();
    expect(
      staleClear.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=;`) && c.includes("Max-Age=0")),
    ).toBe(true);
    expect(
      staleClear.some(
        (c) =>
          c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=;`) &&
          c.includes("Max-Age=0") &&
          !c.includes("HttpOnly"),
      ),
    ).toBe(true);
  });

  test("initial setup sets both rin_session and non-HttpOnly rin_logged_in=1 without Secure over HTTP", async () => {
    const { d1 } = createTestD1();
    invalidateSetupInitializedCache(d1);
    const app = createAuthApp();
    const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

    const setupRes = await app.fetch(
      new Request("http://localhost:8787/v1/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "owner",
          displayName: "Owner",
          password: "owner-password-123",
          siteName: "My Rin",
          siteDescription: "Desc",
          defaultLocale: "en",
          mode: "cookie",
        }),
      }),
      env as never,
    );
    expect(setupRes.status).toBe(201);
    const setCookies = setupRes.headers.getSetCookie();
    const sessionHeader = setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    const hintHeader = setCookies.find((c) => c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=`));

    expect(sessionHeader).toContain("HttpOnly");
    expect(sessionHeader).not.toContain("Secure");
    expect(hintHeader).toStartWith(`${LOGGED_IN_HINT_COOKIE_NAME}=1;`);
    expect(hintHeader).not.toContain("HttpOnly");
    expect(hintHeader).not.toContain("Secure");
    expect(hintHeader).toContain("SameSite=Lax");
  });

  test("OAuth callback sets both rin_session and non-HttpOnly rin_logged_in=1", async () => {
    const { d1 } = createTestD1();
    const mockOAuthPlugin = defineServerPlugin({
      id: "oauth-mock",
      inject: ["auth"],
      apply(ctx) {
        const auth = ctx.require("auth");
        const dispose = auth.registerOAuthProvider({
          id: "mock",
          name: "Mock",
          isEnabled: () => true,
          createProvider: () => ({
            id: "mock",
            getAuthorizationUrl: (_cb, state) => `https://idp.example/auth?state=${state}`,
            exchangeCodeForProfile: async () => ({
              providerUserId: "ext-42",
              username: "oauthuser",
              displayName: "OAuth User",
              email: "oauth@example.com",
              avatarUrl: null,
              accessToken: "mock-token",
            }),
          }),
        });
        ctx.onDispose(dispose);
      },
    });

    const app = createAuthApp([
      {
        id: "oauth-mock",
        defaultEnabled: true,
        manifest: {
          id: "oauth-mock",
          name: "Mock OAuth",
          description: "",
          defaultEnabled: true,
          slots: [],
        },
        load: () => mockOAuthPlugin,
      },
    ]);
    const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

    const startRes = await app.fetch(
      new Request("https://blog.example/v1/auth/oauth/mock?redirect=/dashboard"),
      env as never,
    );
    expect(startRes.status).toBe(302);
    const location = new URL(startRes.headers.get("location")!);
    const state = location.searchParams.get("state")!;
    const oauthCookies = startRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0]!)
      .join("; ");

    const cbRes = await app.fetch(
      new Request(`https://blog.example/v1/auth/oauth/mock/callback?code=abc&state=${state}`, {
        headers: { Cookie: oauthCookies },
      }),
      env as never,
    );
    expect(cbRes.status).toBe(302);
    const cbCookies = cbRes.headers.getSetCookie();
    const sessionHeader = cbCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    const hintHeader = cbCookies.find((c) => c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=`));

    expect(sessionHeader).toBeDefined();
    expect(sessionHeader).toContain("HttpOnly");
    expect(sessionHeader).toContain("Secure");
    expect(hintHeader).toBeDefined();
    expect(hintHeader).toStartWith(`${LOGGED_IN_HINT_COOKIE_NAME}=1;`);
    expect(hintHeader).not.toContain("HttpOnly");
    expect(hintHeader).toContain("Secure");
  });

  test("backfills missing rin_logged_in=1 cookie for existing rin_session without duplicating when already present (#634)", async () => {
    const { sqlite, d1 } = createTestD1();
    const now = "2026-12-18T00:00:00.000Z";
    const passHash = await hashPassword("secret-pass-123");
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, status, created_at, updated_at) VALUES (1, 'alice', 'alice@example.com', ?, 'admin', 'Alice', 'active', ?, ?)",
      )
      .run(passHash, now, now);

    const app = createAuthApp();
    const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

    const loginRes = await app.fetch(
      new Request("https://blog.example/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "secret-pass-123", mode: "cookie" }),
      }),
      env as never,
    );
    expect(loginRes.status).toBe(200);
    const sessionHeader = loginRes.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))!;
    const sessionCookiePair = sessionHeader.split(";")[0]!;

    // 1. Existing pre-v1.0.1 session (rin_session only, missing rin_logged_in) over HTTPS -> backfills hint cookie
    const backfillRes = await app.fetch(
      new Request("https://blog.example/v1/auth/me", {
        headers: { Cookie: sessionCookiePair },
      }),
      env as never,
    );
    expect(backfillRes.status).toBe(200);
    const backfillCookies = backfillRes.headers.getSetCookie();
    const backfilledHint = backfillCookies.find((c) =>
      c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=`),
    );
    expect(backfilledHint).toBeDefined();
    expect(backfilledHint).toStartWith(`${LOGGED_IN_HINT_COOKIE_NAME}=1;`);
    expect(backfilledHint).not.toContain("HttpOnly");
    expect(backfilledHint).toContain("Secure");
    expect(backfilledHint).toContain("Path=/");
    expect(backfilledHint).toContain("SameSite=Lax");
    expect(backfilledHint).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);

    // 2. Subsequent isolate-cached request still missing rin_logged_in over HTTP -> backfills without Secure
    const cachedHttpBackfillRes = await app.fetch(
      new Request("http://localhost:8787/v1/auth/me", {
        headers: { Cookie: sessionCookiePair },
      }),
      env as never,
    );
    expect(cachedHttpBackfillRes.status).toBe(200);
    const httpHint = cachedHttpBackfillRes.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=`));
    expect(httpHint).toBeDefined();
    expect(httpHint).toStartWith(`${LOGGED_IN_HINT_COOKIE_NAME}=1;`);
    expect(httpHint).not.toContain("HttpOnly");
    expect(httpHint).not.toContain("Secure");
    expect(httpHint).toContain("Path=/");
    expect(httpHint).toContain("SameSite=Lax");
    expect(httpHint).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);

    // 3. When rin_logged_in=1 is already present -> no duplicate Set-Cookie emitted
    const alreadyPresentRes = await app.fetch(
      new Request("https://blog.example/v1/auth/me", {
        headers: { Cookie: `${sessionCookiePair}; ${LOGGED_IN_HINT_COOKIE_NAME}=1` },
      }),
      env as never,
    );
    expect(alreadyPresentRes.status).toBe(200);
    expect(
      alreadyPresentRes.headers
        .getSetCookie()
        .some((c) => c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=`)),
    ).toBe(false);

    // 4. Logout with rin_session only clears both cookies and does NOT emit rin_logged_in=1
    const logoutRes = await app.fetch(
      new Request("https://blog.example/v1/auth/logout", {
        method: "POST",
        headers: { Cookie: sessionCookiePair },
      }),
      env as never,
    );
    expect(logoutRes.status).toBe(200);
    const logoutCookies = logoutRes.headers.getSetCookie();
    expect(logoutCookies.some((c) => c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=1;`))).toBe(false);
    expect(
      logoutCookies.some(
        (c) => c.startsWith(`${LOGGED_IN_HINT_COOKIE_NAME}=;`) && c.includes("Max-Age=0"),
      ),
    ).toBe(true);
  });
});
