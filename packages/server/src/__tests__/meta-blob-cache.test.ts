import { Database, type SQLQueryBindings } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import type { RinEnv } from "../env.ts";
import { createPublicMetaApp, invalidateMetaSettingCaches } from "../routes/meta.ts";
import { matchesIfNoneMatch } from "../routes/meta-blob.ts";

// Valid 1x1 transparent PNG
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

interface MockEdgeCacheHandle {
  matchCalls: number;
  putCalls: number;
  failPut: boolean;
}

const originalCachesDescriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");

function installMockCachesDefault(): MockEdgeCacheHandle {
  const store = new Map<string, { status: number; headers: Headers; body: Uint8Array }>();
  const handle: MockEdgeCacheHandle = { matchCalls: 0, putCalls: 0, failPut: false };

  const cache = {
    match: async (request: RequestInfo | URL) => {
      handle.matchCalls += 1;
      const key = request instanceof Request ? request.url : String(request);
      const entry = store.get(key);
      if (!entry) return undefined;
      return new Response(new Uint8Array(entry.body), {
        status: entry.status,
        headers: new Headers(entry.headers),
      });
    },
    put: async (request: RequestInfo | URL, response: Response) => {
      handle.putCalls += 1;
      if (handle.failPut) throw new Error("Simulated Cache API put failure");
      const key = request instanceof Request ? request.url : String(request);
      const body = new Uint8Array(await response.arrayBuffer());
      store.set(key, { status: response.status, headers: new Headers(response.headers), body });
    },
  } as unknown as Cache;

  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    writable: true,
    value: { default: cache },
  });
  return handle;
}

afterEach(() => {
  invalidateMetaSettingCaches();
  if (originalCachesDescriptor) {
    Object.defineProperty(globalThis, "caches", originalCachesDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "caches");
  }
});

function createCountingD1(sqlite: Database, onQuery?: (sql: string) => void): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() => {
        onQuery?.(query);
        const row = sqlite.prepare(query).get(...(bound as SQLQueryBindings[]));
        return (row as T | undefined) ?? null;
      },
      run: async () => {
        onQuery?.(query);
        sqlite.prepare(query).run(...(bound as SQLQueryBindings[]));
        return { success: true, results: [], meta: {} };
      },
      all: async <T = unknown>() => {
        onQuery?.(query);
        const results = sqlite.prepare(query).all(...(bound as SQLQueryBindings[])) as T[];
        return { success: true, results, meta: {} };
      },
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
    withSession: () => createCountingD1(sqlite, onQuery),
  } as unknown as D1Database;
}

function createMockR2Bucket(
  files: Record<string, { bytes: Uint8Array; contentType: string; etag: string }>,
) {
  let getCalls = 0;
  let headCalls = 0;

  const bucket = {
    get: async (key: string) => {
      getCalls += 1;
      const item = files[key];
      if (!item) return null;
      const copy = new Uint8Array(item.bytes);
      return {
        key,
        size: copy.byteLength,
        httpEtag: item.etag,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(copy);
            controller.close();
          },
        }),
        writeHttpMetadata: (headers: Headers) => headers.set("Content-Type", item.contentType),
        arrayBuffer: async () => copy.buffer,
      };
    },
    head: async (key: string) => {
      headCalls += 1;
      const item = files[key];
      if (!item) return null;
      return {
        key,
        size: item.bytes.byteLength,
        httpEtag: item.etag,
        writeHttpMetadata: (headers: Headers) => headers.set("Content-Type", item.contentType),
      };
    },
    put: async () => null,
    delete: async () => {},
  } as unknown as R2Bucket;

  return { bucket, getCounts: () => ({ getCalls, headCalls }) };
}

describe("public /blob/* PoP edge caching via caches.default", () => {
  test("caches R2 GET responses, serves GET/HEAD/304 from cache, and skips Range/Authorization", async () => {
    const edgeCache = installMockCachesDefault();
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT)");

    const r2 = createMockR2Bucket({
      "photos/hero.png": { bytes: TINY_PNG, contentType: "image/png", etag: '"etag-hero-1"' },
    });
    const env = { DB: createCountingD1(sqlite), MEDIA_BUCKET: r2.bucket } as unknown as RinEnv;
    const meta = createPublicMetaApp();

    // 1st GET: cache miss -> hits R2 once and populates caches.default
    const first = await meta.fetch(new Request("https://example.test/blob/photos/hero.png"), env);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/png");
    expect(first.headers.get("etag")).toBe('"etag-hero-1"');
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(TINY_PNG);
    expect(r2.getCounts()).toEqual({ getCalls: 1, headCalls: 0 });
    expect(edgeCache.putCalls).toBe(1);

    // 2nd GET (with unrelated cookie): served from caches.default -> R2 not called again
    const second = await meta.fetch(
      new Request("https://example.test/blob/photos/hero.png", {
        headers: { Cookie: "rin_d1_bm=abc123" },
      }),
      env,
    );
    expect(second.status).toBe(200);
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(TINY_PNG);
    expect(r2.getCounts()).toEqual({ getCalls: 1, headCalls: 0 });

    // HEAD: served from caches.default with empty body and preserved headers
    const headRes = await meta.fetch(
      new Request("https://example.test/blob/photos/hero.png", { method: "HEAD" }),
      env,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-type")).toBe("image/png");
    expect(headRes.headers.get("etag")).toBe('"etag-hero-1"');
    expect(await headRes.text()).toBe("");
    expect(r2.getCounts()).toEqual({ getCalls: 1, headCalls: 0 });

    // Conditional GET & HEAD with matching If-None-Match: 304 straight from caches.default
    const notModGet = await meta.fetch(
      new Request("https://example.test/blob/photos/hero.png", {
        headers: { "If-None-Match": 'W/"etag-hero-1"' },
      }),
      env,
    );
    expect(notModGet.status).toBe(304);
    expect(await notModGet.text()).toBe("");

    const notModHead = await meta.fetch(
      new Request("https://example.test/blob/photos/hero.png", {
        method: "HEAD",
        headers: { "If-None-Match": '"etag-hero-1"' },
      }),
      env,
    );
    expect(notModHead.status).toBe(304);
    expect(r2.getCounts()).toEqual({ getCalls: 1, headCalls: 0 });

    // Range & Authorization requests bypass caches.default
    const rangeRes = await meta.fetch(
      new Request("https://example.test/blob/photos/hero.png", { headers: { Range: "bytes=0-3" } }),
      env,
    );
    const authRes = await meta.fetch(
      new Request("https://example.test/blob/photos/hero.png", {
        headers: { Authorization: "Bearer test-token" },
      }),
      env,
    );
    expect(rangeRes.status).toBe(200);
    expect(authRes.status).toBe(200);
    expect(r2.getCounts()).toEqual({ getCalls: 3, headCalls: 0 });
    expect(edgeCache.putCalls).toBe(1);
  });

  test("caches D1 _site/* assets after 1st GET and serves 2nd GET / 304 without D1 query", async () => {
    const edgeCache = installMockCachesDefault();
    const sqlite = new Database(":memory:");
    sqlite.exec(
      "CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT);" +
        "CREATE TABLE site_assets (key TEXT PRIMARY KEY, content_type TEXT NOT NULL, data_base64 TEXT NOT NULL, size_bytes INTEGER NOT NULL);",
    );
    sqlite
      .prepare(
        "INSERT INTO site_assets (key, content_type, data_base64, size_bytes) VALUES (?, ?, ?, ?)",
      )
      .run(
        "_site/logo.png",
        "image/png",
        Buffer.from(TINY_PNG).toString("base64"),
        TINY_PNG.byteLength,
      );

    let siteAssetQueries = 0;
    const env = {
      DB: createCountingD1(sqlite, (sql) => {
        if (sql.includes("site_assets")) siteAssetQueries += 1;
      }),
    } as unknown as RinEnv;
    const meta = createPublicMetaApp();

    const first = await meta.fetch(new Request("https://example.test/blob/_site/logo.png"), env);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(TINY_PNG);
    expect(siteAssetQueries).toBe(1);
    expect(edgeCache.putCalls).toBe(1);

    const second = await meta.fetch(new Request("https://example.test/blob/_site/logo.png"), env);
    expect(second.status).toBe(200);
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(TINY_PNG);
    expect(siteAssetQueries).toBe(1);

    const notMod = await meta.fetch(
      new Request("https://example.test/blob/_site/logo.png", {
        headers: { "If-None-Match": etag! },
      }),
      env,
    );
    expect(notMod.status).toBe(304);
    expect(siteAssetQueries).toBe(1);
  });

  test("cold HEAD does not poison cache and cache put failure never breaks response", async () => {
    const edgeCache = installMockCachesDefault();
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT)");

    const r2 = createMockR2Bucket({
      "photos/banner.png": { bytes: TINY_PNG, contentType: "image/png", etag: '"etag-banner-1"' },
    });
    const env = { DB: createCountingD1(sqlite), MEDIA_BUCKET: r2.bucket } as unknown as RinEnv;
    const meta = createPublicMetaApp();

    const coldHead = await meta.fetch(
      new Request("https://example.test/blob/photos/banner.png", { method: "HEAD" }),
      env,
    );
    expect(coldHead.status).toBe(200);
    expect(r2.getCounts()).toEqual({ getCalls: 0, headCalls: 1 });
    expect(edgeCache.putCalls).toBe(0);

    edgeCache.failPut = true;
    const res = await meta.fetch(new Request("https://example.test/blob/photos/banner.png"), env);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(TINY_PNG);
    expect(r2.getCounts()).toEqual({ getCalls: 1, headCalls: 1 });
    expect(edgeCache.putCalls).toBe(1);
  });

  test("resolves fallback image variants in parallel, keeps priority order, and cancels unused bodies", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT)");

    const requested: string[] = [];
    const cancelled: string[] = [];
    const bucket = {
      get: async (key: string) => {
        requested.push(key);
        if (!key.startsWith("_variants/")) return null;
        const copy = new Uint8Array(TINY_PNG);
        return {
          key,
          size: copy.byteLength,
          httpEtag: `"etag-${key}"`,
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(copy);
              controller.close();
            },
            cancel() {
              cancelled.push(key);
            },
          }),
          writeHttpMetadata: (headers: Headers) => headers.set("Content-Type", "image/png"),
          arrayBuffer: async () => copy.buffer,
        };
      },
      head: async () => null,
      put: async () => null,
      delete: async () => {},
    } as unknown as R2Bucket;

    const env = { DB: createCountingD1(sqlite), MEDIA_BUCKET: bucket } as unknown as RinEnv;
    const meta = createPublicMetaApp();

    const res = await meta.fetch(
      new Request("https://example.test/blob/photos/hero.png?w=600"),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Rin-Image-Transform")).toMatch(/^pregenerated-/);
    expect(requested.length).toBeGreaterThan(1);
    expect(cancelled).toHaveLength(requested.length - 1);
  });

  test("matchesIfNoneMatch preserves commas inside quoted ETags (RFC 9110)", () => {
    const commaEtag = 'W/"epoch=3|site-mirror,notifications|general,storage"';
    expect(matchesIfNoneMatch(commaEtag, commaEtag)).toBe(true);
    expect(matchesIfNoneMatch(`"other", ${commaEtag}, "another"`, commaEtag)).toBe(true);
    expect(
      matchesIfNoneMatch('"epoch=3|site-mirror,notifications|general,storage"', commaEtag),
    ).toBe(true);
    expect(matchesIfNoneMatch('"site-mirror"', commaEtag)).toBe(false);
    expect(matchesIfNoneMatch('W/"a,\\"b\\"", "c"', 'W/"a,\\"b\\""')).toBe(true);
    expect(matchesIfNoneMatch("*", commaEtag)).toBe(true);
    expect(matchesIfNoneMatch(null, commaEtag)).toBe(false);
  });

  test("cold R2 HEAD with matching If-None-Match returns 304 and skips range sniffing", async () => {
    installMockCachesDefault();
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT)");

    const r2 = createMockR2Bucket({
      "files/bin.dat": {
        bytes: TINY_PNG,
        contentType: "application/octet-stream",
        etag: '"etag-bin-1"',
      },
    });
    const env = { DB: createCountingD1(sqlite), MEDIA_BUCKET: r2.bucket } as unknown as RinEnv;
    const meta = createPublicMetaApp();

    const res = await meta.fetch(
      new Request("https://example.test/blob/files/bin.dat", {
        method: "HEAD",
        headers: { "If-None-Match": 'W/"etag-bin-1"' },
      }),
      env,
    );
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe('"etag-bin-1"');
    expect(res.headers.get("cache-control")).toBeTruthy();
    expect(await res.text()).toBe("");
    expect(r2.getCounts()).toEqual({ getCalls: 0, headCalls: 1 });
  });

  test("dynamic favicon redirects safe root-relative paths and prevents self-redirect loops and unsafe targets", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT)");
    const env = { DB: createCountingD1(sqlite) } as unknown as RinEnv;
    const meta = createPublicMetaApp();

    const setFavicon = (value: string) => {
      invalidateMetaSettingCaches();
      sqlite
        .prepare("INSERT OR REPLACE INTO site_settings (key, value_json) VALUES (?, ?)")
        .run("site.favicon", JSON.stringify(value));
    };

    setFavicon("/assets/favicon.png");
    const relRes = await meta.fetch(new Request("https://example.test/favicon.ico"), env);
    expect(relRes.status).toBe(302);
    expect(relRes.headers.get("location")).toBe("/assets/favicon.png");

    setFavicon("/favicon.ico");
    const selfLoopRes = await meta.fetch(new Request("https://example.test/favicon.ico"), env);
    expect(selfLoopRes.status).toBe(404);

    setFavicon("/favicon.ico?v=2");
    const selfLoopQueryRes = await meta.fetch(new Request("https://example.test/favicon.ico"), env);
    expect(selfLoopQueryRes.status).toBe(404);

    setFavicon("//evil.com/icon.png");
    const protoRelRes = await meta.fetch(new Request("https://example.test/favicon.ico"), env);
    expect(protoRelRes.status).toBe(404);

    setFavicon("/bad\\icon.png");
    const backslashRes = await meta.fetch(new Request("https://example.test/favicon.ico"), env);
    expect(backslashRes.status).toBe(404);

    // Reject malformed URLs and URLs containing embedded credentials
    for (const badRemote of [
      "https://[invalid",
      "https://",
      "https://user:pass@example.com/icon.png",
      "https://user@example.com/icon.png",
      "http://:pass@example.com/icon.png",
      "javascript:alert(1)",
    ]) {
      setFavicon(badRemote);
      const res = await meta.fetch(new Request("https://example.test/favicon.ico"), env);
      expect(res.status).toBe(404);
    }

    // Valid remote https URL redirects cleanly
    setFavicon("https://cdn.example.com/favicon.png");
    const validRemoteRes = await meta.fetch(new Request("https://example.test/favicon.ico"), env);
    expect(validRemoteRes.status).toBe(302);
    expect(validRemoteRes.headers.get("location")).toBe("https://cdn.example.com/favicon.png");

    // /blob/* favicon with ?query and/or #hash resolves cleanly instead of 404
    sqlite.exec(
      "CREATE TABLE site_assets (key TEXT PRIMARY KEY, content_type TEXT NOT NULL, data_base64 TEXT NOT NULL, size_bytes INTEGER NOT NULL)",
    );
    sqlite
      .prepare(
        "INSERT INTO site_assets (key, content_type, data_base64, size_bytes) VALUES (?, ?, ?, ?)",
      )
      .run(
        "_site/logo.png",
        "image/png",
        Buffer.from(TINY_PNG).toString("base64"),
        TINY_PNG.byteLength,
      );

    for (const favWithSuffix of [
      "/blob/_site/logo.png?v=1",
      "/blob/_site/logo.png#blurhash=abc123",
      "/blob/_site/logo.png?v=2#blurhash=xyz",
    ]) {
      setFavicon(favWithSuffix);
      const blobFavRes = await meta.fetch(new Request("https://example.test/favicon.ico"), env);
      expect(blobFavRes.status).toBe(200);
      expect(blobFavRes.headers.get("content-type")).toBe("image/png");
      expect(new Uint8Array(await blobFavRes.arrayBuffer())).toEqual(TINY_PNG);
    }

    sqlite.close();
  });
});
