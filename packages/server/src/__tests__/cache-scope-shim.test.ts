import { describe, expect, test } from "bun:test";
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
import {
  MUTATED_HEADER as D1_SESSION_MUTATED_HEADER,
  D1_SKIP_BOOKMARK_HEADER as D1_SESSION_SKIP_HEADER,
} from "../middleware/d1-session.ts";

describe("@openrin/server/cache-scope compatibility shim", () => {
  test("re-exports d1-session constants and skipD1Bookmark", () => {
    expect(D1_SKIP_BOOKMARK_HEADER).toBe(D1_SESSION_SKIP_HEADER);
    expect(MUTATED_HEADER).toBe(D1_SESSION_MUTATED_HEADER);

    const written = new Map<string, string>();
    const writer = {
      header: (k: string, v: string) => {
        written.set(k, v);
      },
    };
    skipD1Bookmark(writer);
    expect(written.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");
  });

  test("setCacheScope and cacheScopeMiddleware are safe no-ops while helpers preserve contract", async () => {
    const written = new Map<string, string>();
    setCacheScope(
      {
        header: (k, v) => {
          written.set(k, v);
        },
      },
      "full",
      { deferStaticSync: true },
    );
    expect(written.size).toBe(0);

    let nextCalled = false;
    await cacheScopeMiddleware("none")({} as never, async () => {
      nextCalled = true;
    });
    expect(nextCalled).toBe(true);

    expect(resourceCacheScope("entry", [1, 2, 1, -1])).toBe("entry:1,2");
    expect(resourceCacheScope("entry", [])).toBe("none");
    expect(getCacheScope(new Headers({ [CACHE_SCOPE_HEADER]: "plugin:demo" }))).toBe("plugin:demo");
    expect(getCacheScope(new Headers())).toBeNull();
    expect(isStaticSyncDeferred(new Headers({ [CACHE_DEFER_SYNC_HEADER]: "1" }))).toBe(true);
    expect(isStaticSyncDeferred(new Headers())).toBe(false);
  });
});
