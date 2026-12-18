import { describe, expect, test } from "bun:test";
import type { UserDTO } from "@openrin/contracts";
import type { RinEnv, ServerEnv } from "../env.ts";
import { Router } from "../host/router.ts";
import { resourceCacheScope, setCacheScope, skipD1Bookmark } from "../middleware/cache-scope.ts";
import {
  D1_BOOKMARK_COOKIE,
  D1_BOOKMARK_HEADER,
  D1_SKIP_BOOKMARK_HEADER,
  d1SessionMiddleware,
} from "../middleware/d1-session.ts";

function createBookmarkD1(bookmark: string): D1Database {
  const session = {
    prepare: () => {
      throw new Error("not used");
    },
    batch: async () => [],
    getBookmark: () => bookmark,
  } as unknown as D1DatabaseSession;

  return {
    prepare: () => {
      throw new Error("not used");
    },
    batch: async () => [],
    exec: async () => ({ count: 0, duration: 0 }),
    dump: async () => new ArrayBuffer(0),
    withSession: () => session,
  } as unknown as D1Database;
}

const TEST_USER: UserDTO = {
  id: 1,
  username: "admin",
  displayName: "Admin",
  email: "admin@example.test",
  avatarUrl: null,
  role: "admin",
  status: "active",
  createdAt: "2026-01-01T00:00:00Z",
};

function createTestApp(bookmark: string): { app: Router<ServerEnv>; env: RinEnv } {
  const db = createBookmarkD1(bookmark);
  const env = { DB: db } as unknown as RinEnv;
  const app = new Router<ServerEnv>();

  app.use("*", async (c, next) => {
    c.set("rawDb", db);
    c.set("db", db);
    c.set("user", null);
    c.set("authMode", null);
    c.set("sessionId", null);
    await next();
  });
  app.use("*", d1SessionMiddleware);
  app.use("*", async (c, next) => {
    if (c.req.header("x-test-auth") === "1") {
      c.set("user", TEST_USER);
      c.set("authMode", "bearer");
    }
    await next();
  });

  app.post("/telemetry", (c) => {
    setCacheScope(c, "none");
    return c.json({ ok: true });
  });

  app.post("/skip-header", (c) => {
    setCacheScope(c, "full");
    skipD1Bookmark(c);
    return c.json({ ok: true });
  });

  app.post("/comment", (c) => {
    setCacheScope(c, resourceCacheScope("comment", 1));
    return c.json({ ok: true });
  });

  return { app, env };
}

describe("d1SessionMiddleware bookmark cookie suppression", () => {
  test("skips rin_d1_bm cookie on unauthenticated POST with X-Rin-Cache-Scope: none", async () => {
    const { app, env } = createTestApp("bm-telemetry-1");
    const res = await app.fetch(
      new Request("https://example.test/telemetry", { method: "POST" }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get(D1_BOOKMARK_HEADER)).toBe("bm-telemetry-1");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  test("skips rin_d1_bm cookie and strips X-Rin-Skip-D1-Bookmark header", async () => {
    const { app, env } = createTestApp("bm-skip-1");

    const unauthRes = await app.fetch(
      new Request("https://example.test/skip-header", { method: "POST" }),
      env,
    );
    expect(unauthRes.status).toBe(200);
    expect(unauthRes.headers.get(D1_BOOKMARK_HEADER)).toBe("bm-skip-1");
    expect(unauthRes.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBeNull();
    expect(unauthRes.headers.get("set-cookie")).toBeNull();

    const authRes = await app.fetch(
      new Request("https://example.test/skip-header", {
        method: "POST",
        headers: { "X-Test-Auth": "1" },
      }),
      env,
    );
    expect(authRes.status).toBe(200);
    expect(authRes.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBeNull();
    expect(authRes.headers.get("set-cookie")).toBeNull();
  });

  test("still sets rin_d1_bm cookie on authenticated POST even with X-Rin-Cache-Scope: none", async () => {
    const { app, env } = createTestApp("bm-auth-1");
    const res = await app.fetch(
      new Request("https://example.test/telemetry", {
        method: "POST",
        headers: { "X-Test-Auth": "1" },
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get(D1_BOOKMARK_HEADER)).toBe("bm-auth-1");
    const setCookieHeader = res.headers.get("set-cookie") ?? "";
    expect(setCookieHeader).toContain(`${D1_BOOKMARK_COOKIE}=bm-auth-1`);
    expect(setCookieHeader).toContain("HttpOnly");
    expect(setCookieHeader).toContain("Secure");
  });

  test("still sets rin_d1_bm cookie on unauthenticated POST with public cache scope", async () => {
    const { app, env } = createTestApp("bm-comment-1");
    const res = await app.fetch(
      new Request("https://example.test/comment", { method: "POST" }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get(D1_BOOKMARK_HEADER)).toBe("bm-comment-1");
    const setCookieHeader = res.headers.get("set-cookie") ?? "";
    expect(setCookieHeader).toContain(`${D1_BOOKMARK_COOKIE}=bm-comment-1`);
  });
});
