import { describe, expect, test } from "bun:test";
import type { RinEnv, ServerEnv } from "../env.ts";
import { Router } from "../host/router.ts";
import {
  CACHE_DEFER_SYNC_HEADER,
  CACHE_SCOPE_HEADER,
  cacheScopeMiddleware,
  D1_SKIP_BOOKMARK_HEADER,
  getCacheScope,
  isStaticSyncDeferred,
  MUTATED_HEADER,
  resourceCacheScope,
  setCacheScope,
  skipD1Bookmark,
} from "../middleware/cache-scope.ts";

describe("cache-scope helpers", () => {
  test("exports canonical header constants", () => {
    expect(CACHE_SCOPE_HEADER).toBe("X-Rin-Cache-Scope");
    expect(CACHE_DEFER_SYNC_HEADER).toBe("X-Rin-Cache-Defer-Sync");
    expect(D1_SKIP_BOOKMARK_HEADER).toBe("X-Rin-Skip-D1-Bookmark");
    expect(MUTATED_HEADER).toBe("X-Rin-Mutated");
  });

  test("resourceCacheScope dedupes positive safe integers and returns none when empty", () => {
    expect(resourceCacheScope("entry", 42)).toBe("entry:42");
    expect(resourceCacheScope("comment", [5, 2, 5, 8, 2])).toBe("comment:5,2,8");
    expect(resourceCacheScope("entry", [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])).toBe(
      "none",
    );
    expect(resourceCacheScope("entry", [])).toBe("none");
    expect(resourceCacheScope("   ", [1, 2])).toBe("none");
    expect(resourceCacheScope(" entry ", [1, -2, 3])).toBe("entry:1,3");
  });

  test("setCacheScope and skipD1Bookmark set headers cleanly on router responses", async () => {
    const app = new Router<ServerEnv>();
    const env = {} as unknown as RinEnv;

    app.post("/default", (c) => {
      setCacheScope(c, resourceCacheScope("entry", [7, 7, 9]));
      return c.json({ ok: true });
    });

    app.post("/deferred", (c) => {
      setCacheScope(c, "entry:12", { deferStaticSync: true });
      skipD1Bookmark(c);
      return c.json({ ok: true });
    });

    const res1 = await app.fetch(
      new Request("https://example.test/default", { method: "POST" }),
      env,
    );
    expect(getCacheScope(res1.headers)).toBe("entry:7,9");
    expect(isStaticSyncDeferred(res1.headers)).toBe(false);
    expect(res1.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBeNull();

    const res2 = await app.fetch(
      new Request("https://example.test/deferred", { method: "POST" }),
      env,
    );
    expect(getCacheScope(res2.headers)).toBe("entry:12");
    expect(isStaticSyncDeferred(res2.headers)).toBe(true);
    expect(res2.headers.get(CACHE_DEFER_SYNC_HEADER)).toBe("1");
    expect(res2.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");
  });

  test("isStaticSyncDeferred supports both canonical and legacy X-Rin-Mirror-Deferred headers", () => {
    expect(isStaticSyncDeferred(new Headers())).toBe(false);
    expect(isStaticSyncDeferred(new Headers({ [CACHE_DEFER_SYNC_HEADER]: "0" }))).toBe(false);
    expect(isStaticSyncDeferred(new Headers({ [CACHE_DEFER_SYNC_HEADER]: "1" }))).toBe(true);
    expect(isStaticSyncDeferred(new Headers({ "X-Rin-Mirror-Deferred": "1" }))).toBe(true);
    expect(isStaticSyncDeferred(new Headers({ "X-Rin-Mirror-Deferred": " 1 " }))).toBe(true);
  });

  test("getCacheScope trims whitespace and returns null when empty or missing", () => {
    expect(getCacheScope(new Headers())).toBeNull();
    expect(getCacheScope(new Headers({ [CACHE_SCOPE_HEADER]: "   " }))).toBeNull();
    expect(getCacheScope(new Headers({ [CACHE_SCOPE_HEADER]: " full " }))).toBe("full");
  });

  test("cacheScopeMiddleware sets fallback scope only on mutating methods without existing scope", async () => {
    const app = new Router<ServerEnv>();
    const env = {} as unknown as RinEnv;
    app.use("*", cacheScopeMiddleware("none"));
    app.get("/read", (c) => c.json({ ok: true }));
    app.post("/default", (c) => c.json({ ok: true }));
    app.post("/override", (c) => {
      setCacheScope(c, "full");
      return c.json({ ok: true });
    });

    const readRes = await app.fetch(new Request("https://example.test/read"), env);
    expect(getCacheScope(readRes.headers)).toBeNull();

    const defaultRes = await app.fetch(
      new Request("https://example.test/default", { method: "POST" }),
      env,
    );
    expect(getCacheScope(defaultRes.headers)).toBe("none");

    const overrideRes = await app.fetch(
      new Request("https://example.test/override", { method: "POST" }),
      env,
    );
    expect(getCacheScope(overrideRes.headers)).toBe("full");
  });
});
