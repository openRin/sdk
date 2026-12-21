import { Database, type SQLQueryBindings } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import type { StoredStorageConfig } from "../infra/settings-store.ts";
import { resolveSettingsCacheScope } from "../routes/admin-settings.ts";
import { createPublicMetaApp } from "../routes/meta.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function createTestD1(sqlite: Database, onRun?: (query: string) => void): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() =>
        (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null,
      run: async () => {
        onRun?.(query);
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
    withSession: () => createTestD1(sqlite, onRun),
  } as unknown as D1Database;
}

async function setupD1OnlyEnv(): Promise<{
  env: RinEnv;
  sqlite: Database;
  authHeader: string;
  authorAuthHeader: string;
  memberAuthHeader: string;
}> {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const adminPat = "rin_pat_test_asset_upload_token";
  const authorPat = "rin_pat_test_asset_upload_author";
  const memberPat = "rin_pat_test_asset_upload_member";
  const [adminHash, authorHash, memberHash] = await Promise.all([
    sha256Hex(adminPat),
    sha256Hex(authorPat),
    sha256Hex(memberPat),
  ]);
  sqlite
    .prepare(
      "INSERT INTO users (username, display_name, role, status) VALUES ('admin', 'Admin', 'admin', 'active'), ('author', 'Author', 'author', 'active'), ('member', 'Member', 'member', 'active')",
    )
    .run();
  const insertToken = sqlite.prepare(
    "INSERT INTO api_tokens (user_id, name, token_hash, prefix) VALUES (?, 'test', ?, 'rin_pat_')",
  );
  insertToken.run(1, adminHash);
  insertToken.run(2, authorHash);
  insertToken.run(3, memberHash);

  const env = { DB: createTestD1(sqlite) } as unknown as RinEnv;
  return {
    env,
    sqlite,
    authHeader: `Bearer ${adminPat}`,
    authorAuthHeader: `Bearer ${authorPat}`,
    memberAuthHeader: `Bearer ${memberPat}`,
  };
}

// Valid 1x1 transparent PNG
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

describe("built-in site asset upload & D1 /blob/_site/* fallback", () => {
  test("uploads PNG and sanitized SVG on D1-only env and serves via /blob/_site/*", async () => {
    const { env, authHeader } = await setupD1OnlyEnv();
    const api = createApiApp({ declaredBindings: ["db", "queue"] });
    const meta = createPublicMetaApp();

    // Unauthenticated upload must fail with 401
    const unauthForm = new FormData();
    unauthForm.append("file", new File([TINY_PNG], "logo.png", { type: "image/png" }));
    const unauthRes = await api.fetch(
      new Request("https://example.test/v1/admin/assets/upload", {
        method: "POST",
        body: unauthForm,
      }),
      env,
    );
    expect(unauthRes.status).toBe(401);

    // Upload PNG (even before 0001_site_assets migration runs, route ensures table)
    const pngForm = new FormData();
    pngForm.append("file", new File([TINY_PNG], "logo.png", { type: "image/png" }));
    const uploadRes = await api.fetch(
      new Request("https://example.test/v1/admin/assets/upload", {
        method: "POST",
        headers: { Authorization: authHeader },
        body: pngForm,
      }),
      env,
    );
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.headers.get("X-Rin-Cache-Scope")).toBe("none");
    const { url: pngUrl } = (await uploadRes.json()) as { url: string };
    expect(pngUrl).toMatch(/^\/blob\/_site\/[0-9a-f]{16}\.png$/);

    // Serve PNG via GET /blob/_site/...
    const blobRes = await meta.fetch(new Request(`https://example.test${pngUrl}`), env);
    expect(blobRes.status).toBe(200);
    expect(blobRes.headers.get("content-type")).toBe("image/png");
    const etag = blobRes.headers.get("etag");
    expect(etag).toBeTruthy();
    const servedBytes = new Uint8Array(await blobRes.arrayBuffer());
    expect(servedBytes).toEqual(TINY_PNG);

    // Conditional 304 via If-None-Match
    const notModRes = await meta.fetch(
      new Request(`https://example.test${pngUrl}`, {
        headers: { "If-None-Match": etag! },
      }),
      env,
    );
    expect(notModRes.status).toBe(304);

    // Upload SVG with dangerous script stripped
    const svgForm = new FormData();
    svgForm.append(
      "file",
      new File(
        ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><circle r="5"/></svg>'],
        "icon.svg",
        { type: "image/svg+xml" },
      ),
    );
    const svgUploadRes = await api.fetch(
      new Request("https://example.test/v1/admin/assets/upload", {
        method: "POST",
        headers: { Authorization: authHeader },
        body: svgForm,
      }),
      env,
    );
    expect(svgUploadRes.status).toBe(200);
    const { url: svgUrl } = (await svgUploadRes.json()) as { url: string };
    expect(svgUrl).toMatch(/^\/blob\/_site\/[0-9a-f]{16}\.svg$/);

    const svgBlobRes = await meta.fetch(new Request(`https://example.test${svgUrl}`), env);
    expect(svgBlobRes.status).toBe(200);
    expect(svgBlobRes.headers.get("content-type")).toBe("image/svg+xml");
    const svgText = await svgBlobRes.text();
    expect(svgText).toContain("<svg");
    expect(svgText).not.toContain("<script");

    // Upload SVG containing div/iframe srcdoc, foreignObject, and CSS-escaped external URL
    const trickySvgForm = new FormData();
    trickySvgForm.append(
      "file",
      new File(
        [
          '<svg xmlns="http://www.w3.org/2000/svg"><div><iframe srcdoc="<script>alert(1)</script>" sandbox="allow-scripts"></iframe></div><foreignObject><p>xss</p></foreignObject><style>.a{background:\\75 rl(https://evil.example/track.png);fill:url(#g)}</style><rect class="a" width="10" height="10"/></svg>',
        ],
        "tricky.svg",
        { type: "image/svg+xml" },
      ),
    );
    const trickyRes = await api.fetch(
      new Request("https://example.test/v1/admin/assets/upload", {
        method: "POST",
        headers: { Authorization: authHeader },
        body: trickySvgForm,
      }),
      env,
    );
    expect(trickyRes.status).toBe(200);
    const { url: trickyUrl } = (await trickyRes.json()) as { url: string };
    const trickyBlobRes = await meta.fetch(new Request(`https://example.test${trickyUrl}`), env);
    expect(trickyBlobRes.status).toBe(200);
    const trickyText = await trickyBlobRes.text();
    expect(trickyText).toContain('<rect class="a" width="10" height="10"/>');
    expect(trickyText).toContain("fill:url(#g)");
    expect(trickyText).not.toContain("<iframe");
    expect(trickyText).not.toContain("srcdoc");
    expect(trickyText).not.toContain("allow-scripts");
    expect(trickyText).not.toContain("foreignObject");
    expect(trickyText).not.toContain("<div");
    expect(trickyText).not.toContain("evil.example");

    // Reject oversized (>512KB) upload on D1-only env
    const bigPng = new Uint8Array(513 * 1024);
    bigPng.set(TINY_PNG, 0);
    const bigForm = new FormData();
    bigForm.append("file", new File([bigPng], "big.png", { type: "image/png" }));
    const bigRes = await api.fetch(
      new Request("https://example.test/v1/admin/assets/upload", {
        method: "POST",
        headers: { Authorization: authHeader },
        body: bigForm,
      }),
      env,
    );
    expect(bigRes.status).toBe(413);

    // Health exposes declaredBindings
    const healthRes = await api.fetch(new Request("https://example.test/v1/health"), env);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { declaredBindings?: string[] };
    expect(healthJson.declaredBindings).toEqual(["db", "queue"]);
  });

  test("returns 404 gracefully when site_assets table does not exist", async () => {
    const { env } = await setupD1OnlyEnv();
    const meta = createPublicMetaApp();
    const res = await meta.fetch(
      new Request("https://example.test/blob/_site/0123456789abcdef.png"),
      env,
    );
    expect(res.status).toBe(404);
  });

  test("resolveSettingsCacheScope scopes full, friends, and none patches", () => {
    expect(resolveSettingsCacheScope({ siteName: "Rin" })).toBe("full");
    expect(resolveSettingsCacheScope({ sections: { r2Cache: {} } })).toBe("full");
    expect(resolveSettingsCacheScope({ sections: { turnstile: { enabled: true } } })).toBe("full");
    expect(resolveSettingsCacheScope({ sections: { friends: { noticeMd: "Hi" } } })).toBe(
      "friends",
    );
    expect(resolveSettingsCacheScope({ sections: { friends: { autoAccept: true } } })).toBe("none");
    expect(resolveSettingsCacheScope({ corsOrigins: ["https://a.test"] })).toBe("none");
    expect(resolveSettingsCacheScope({ sections: { ai: { model: "x" }, storage: {} } })).toBe(
      "none",
    );
  });

  test("rejects member role with 403 and allows author/admin roles on POST /v1/admin/assets/upload", async () => {
    const { env, authHeader, authorAuthHeader, memberAuthHeader } = await setupD1OnlyEnv();
    const api = createApiApp({ declaredBindings: ["db", "queue"] });

    const uploadWith = (header: string) => {
      const form = new FormData();
      form.append("file", new File([TINY_PNG], "avatar.png", { type: "image/png" }));
      return api.fetch(
        new Request("https://example.test/v1/admin/assets/upload", {
          method: "POST",
          headers: { Authorization: header },
          body: form,
        }),
        env,
      );
    };

    const memberRes = await uploadWith(memberAuthHeader);
    expect(memberRes.status).toBe(403);

    const authorRes = await uploadWith(authorAuthHeader);
    expect(authorRes.status).toBe(200);

    const adminRes = await uploadWith(authHeader);
    expect(adminRes.status).toBe(200);
  });

  test("PATCH /v1/admin/settings diffs stored values so unchanged site-wide fields yield cache scope none", async () => {
    const { env, authHeader } = await setupD1OnlyEnv();
    const api = createApiApp();

    const patchSettings = (payload: Record<string, unknown>) =>
      api.fetch(
        new Request("https://example.test/v1/admin/settings", {
          method: "PATCH",
          headers: { Authorization: authHeader, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        env,
      );

    // Initial write for brand-new siteName key triggers full scope
    const first = await patchSettings({ siteName: "My Blog" });
    expect(first.status).toBe(200);
    expect(first.headers.get("X-Rin-Cache-Scope")).toBe("full");

    // Re-submitting unchanged siteName while updating corsOrigins triggers none
    const unchangedWithCors = await patchSettings({
      siteName: "My Blog",
      corsOrigins: ["https://admin.example.test"],
    });
    expect(unchangedWithCors.status).toBe(200);
    expect(unchangedWithCors.headers.get("X-Rin-Cache-Scope")).toBe("none");

    // Changing siteName triggers full
    const renamed = await patchSettings({
      siteName: "Renamed Blog",
      corsOrigins: ["https://admin.example.test"],
    });
    expect(renamed.status).toBe(200);
    expect(renamed.headers.get("X-Rin-Cache-Scope")).toBe("full");
  });

  test("PATCH /v1/admin/settings writes only changed keys and skips D1 batch when diff is empty", async () => {
    const { sqlite, authHeader } = await setupD1OnlyEnv();
    const writtenKeys: string[] = [];
    let batchCalls = 0;
    const baseDb = createTestD1(sqlite);
    const trackingDb = {
      ...baseDb,
      prepare: (query: string) => {
        const wrap = (bound: unknown[] = []): D1PreparedStatement =>
          ({
            bind: (...values: unknown[]) => wrap(values),
            first: async <T = unknown>() =>
              (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ??
              null,
            run: async () => {
              sqlite.prepare(query).run(...(bound as SQLQueryBindings[]));
              return { success: true, results: [], meta: {} };
            },
            all: async <T = unknown>() => {
              if (query.startsWith("INSERT INTO site_settings") && typeof bound[0] === "string") {
                writtenKeys.push(bound[0]);
              }
              return {
                success: true,
                results: sqlite.prepare(query).all(...(bound as SQLQueryBindings[])) as T[],
                meta: {},
              };
            },
            raw: async () => [],
          }) as unknown as D1PreparedStatement;
        return wrap();
      },
      batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
        batchCalls += 1;
        return Promise.all(stmts.map((s) => s.all<T>()));
      },
      withSession: () => trackingDb,
    } as unknown as D1Database;
    const env = { DB: trackingDb } as unknown as RinEnv;
    const api = createApiApp();

    const patchSettings = (payload: Record<string, unknown>) =>
      api.fetch(
        new Request("https://example.test/v1/admin/settings", {
          method: "PATCH",
          headers: { Authorization: authHeader, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        env,
      );

    await patchSettings({ siteName: "Alpha", corsOrigins: ["https://a.test"] });
    writtenKeys.length = 0;
    batchCalls = 0;

    // Only corsOrigins changed: site.name must NOT be rewritten
    await patchSettings({ siteName: "Alpha", corsOrigins: ["https://b.test"] });
    expect(batchCalls).toBe(1);
    expect(writtenKeys).toEqual([SETTING_KEYS.ADMIN_CORS_ORIGINS]);

    writtenKeys.length = 0;
    batchCalls = 0;
    // Completely empty diff: zero D1 batch writes and no cache epoch bump
    await patchSettings({ siteName: "Alpha", corsOrigins: ["https://b.test"] });
    expect(batchCalls).toBe(0);
    expect(writtenKeys).toEqual([]);
    sqlite.close();
  });
});

interface MockR2PutRecord {
  key: string;
  size: number;
  contentType: string;
  onlyIf?: R2PutOptions["onlyIf"];
}

function createMockR2Storage(
  initial: Record<string, { bytes: Uint8Array; contentType?: string }> = {},
) {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>(
    Object.entries(initial).map(([k, v]) => [k, { ...v }]),
  );
  let headCalls = 0;
  let putCalls = 0;
  const putRecords: MockR2PutRecord[] = [];

  const bucket = {
    head: async (key: string) => {
      headCalls += 1;
      const item = objects.get(key);
      if (!item) return null;
      return {
        key,
        size: item.bytes.byteLength,
        httpEtag: `"${key}-${item.bytes.byteLength}"`,
        ...(item.contentType ? { httpMetadata: { contentType: item.contentType } } : {}),
      };
    },
    get: async (key: string) => {
      const item = objects.get(key);
      if (!item) return null;
      const copy = new Uint8Array(item.bytes);
      return {
        key,
        size: copy.byteLength,
        httpEtag: `"${key}-${copy.byteLength}"`,
        httpMetadata: item.contentType ? { contentType: item.contentType } : {},
        arrayBuffer: async () => copy.buffer,
      };
    },
    put: async (key: string, value: Uint8Array | ArrayBuffer, options?: R2PutOptions) => {
      putCalls += 1;
      const bytes = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value);
      const httpMeta = options?.httpMetadata as R2HTTPMetadata | undefined;
      const contentType = httpMeta?.contentType ?? "application/octet-stream";
      const onlyIf = options?.onlyIf as { etagDoesNotMatch?: string } | undefined;
      putRecords.push({
        key,
        size: bytes.byteLength,
        contentType,
        onlyIf: options?.onlyIf,
      });
      if (onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) {
        return null;
      }
      objects.set(key, { bytes, contentType });
      return {
        key,
        size: bytes.byteLength,
        httpEtag: `"${key}-${bytes.byteLength}"`,
        httpMetadata: { contentType },
      };
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
  } as unknown as R2Bucket;

  return {
    bucket,
    objects,
    getCounts: () => ({ headCalls, putCalls }),
    putRecords,
  };
}

describe("admin asset upload deduplication across R2, S3, and D1", () => {
  test("skips redundant R2 PUT on duplicate PNG and sanitized SVG uploads", async () => {
    const { env: baseEnv, authHeader } = await setupD1OnlyEnv();
    const r2Mock = createMockR2Storage();
    const env = { ...baseEnv, R2: r2Mock.bucket } as unknown as RinEnv;
    const api = createApiApp({ declaredBindings: ["db", "r2"] });

    const uploadAsset = (bytes: BlobPart, filename: string, type: string) => {
      const form = new FormData();
      form.append("file", new File([bytes], filename, { type }));
      return api.fetch(
        new Request("https://example.test/v1/admin/assets/upload", {
          method: "POST",
          headers: { Authorization: authHeader },
          body: form,
        }),
        env,
      );
    };

    // 1st PNG upload performs HEAD + conditional PUT
    const firstPng = await uploadAsset(TINY_PNG, "favicon.png", "image/png");
    expect(firstPng.status).toBe(200);
    const firstPngJson = (await firstPng.json()) as { url: string };
    expect(firstPngJson.url).toMatch(/^\/blob\/_site\/[0-9a-f]{16}\.png$/);
    expect(r2Mock.getCounts()).toEqual({ headCalls: 1, putCalls: 1 });
    expect(r2Mock.putRecords[0]?.onlyIf).toEqual({ etagDoesNotMatch: "*" });

    // 2nd identical PNG upload (even with different filename) skips PUT completely
    const secondPng = await uploadAsset(TINY_PNG, "avatar-copy.png", "image/png");
    expect(secondPng.status).toBe(200);
    const secondPngJson = (await secondPng.json()) as { url: string };
    expect(secondPngJson.url).toBe(firstPngJson.url);
    expect(r2Mock.getCounts()).toEqual({ headCalls: 2, putCalls: 1 });

    // 1st SVG upload sanitizes and performs HEAD + PUT
    const firstSvg = await uploadAsset(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><circle r="5"/></svg>',
      "logo.svg",
      "image/svg+xml",
    );
    expect(firstSvg.status).toBe(200);
    const firstSvgJson = (await firstSvg.json()) as { url: string };
    expect(firstSvgJson.url).toMatch(/^\/blob\/_site\/[0-9a-f]{16}\.svg$/);
    expect(r2Mock.getCounts()).toEqual({ headCalls: 3, putCalls: 2 });
    expect(r2Mock.putRecords[1]?.contentType).toBe("image/svg+xml");

    // 2nd SVG that sanitizes to the same bytes skips PUT completely
    const secondSvg = await uploadAsset(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(2)</script><circle r="5"/></svg>',
      "logo-duplicate.svg",
      "image/svg+xml",
    );
    expect(secondSvg.status).toBe(200);
    const secondSvgJson = (await secondSvg.json()) as { url: string };
    expect(secondSvgJson.url).toBe(firstSvgJson.url);
    expect(r2Mock.getCounts()).toEqual({ headCalls: 4, putCalls: 2 });
  });

  test("repairs R2 object when existing key has mismatched size or contentType", async () => {
    const { env: baseEnv, authHeader } = await setupD1OnlyEnv();
    const api = createApiApp({ declaredBindings: ["db", "r2"] });

    // Compute the exact content-addressed key for TINY_PNG via initial upload
    const seedR2 = createMockR2Storage();
    const seedEnv = { ...baseEnv, R2: seedR2.bucket } as unknown as RinEnv;
    const form1 = new FormData();
    form1.append("file", new File([TINY_PNG], "favicon.png", { type: "image/png" }));
    const res1 = await api.fetch(
      new Request("https://example.test/v1/admin/assets/upload", {
        method: "POST",
        headers: { Authorization: authHeader },
        body: form1,
      }),
      seedEnv,
    );
    const { url } = (await res1.json()) as { url: string };
    const key = url.replace(/^\/blob\//, "");

    // Pre-populate key with wrong contentType and wrong size -> must overwrite without onlyIf
    const corruptedR2 = createMockR2Storage({
      [key]: { bytes: new Uint8Array([1, 2, 3]), contentType: "application/octet-stream" },
    });
    const repairEnv = { ...baseEnv, R2: corruptedR2.bucket } as unknown as RinEnv;
    const form2 = new FormData();
    form2.append("file", new File([TINY_PNG], "favicon.png", { type: "image/png" }));
    const res2 = await api.fetch(
      new Request("https://example.test/v1/admin/assets/upload", {
        method: "POST",
        headers: { Authorization: authHeader },
        body: form2,
      }),
      repairEnv,
    );
    expect(res2.status).toBe(200);
    expect(corruptedR2.getCounts()).toEqual({ headCalls: 1, putCalls: 1 });
    expect(corruptedR2.putRecords[0]?.onlyIf).toBeUndefined();
    expect(corruptedR2.objects.get(key)?.bytes).toEqual(TINY_PNG);
    expect(corruptedR2.objects.get(key)?.contentType).toBe("image/png");
  });

  test("skips redundant S3 PUT on duplicate PNG and SVG uploads, and falls back when HEAD returns 403", async () => {
    const { env, sqlite, authHeader } = await setupD1OnlyEnv();
    const s3Cfg: StoredStorageConfig = {
      s3Endpoint: "https://s3.example.test",
      s3Region: "auto",
      s3Bucket: "site-assets",
      s3AccessKeyId: "AKIAEXAMPLE",
      s3SecretAccessKey: "secret-example-key",
      s3AccessHost: "https://cdn.example.test",
      s3Folder: "",
      s3ForcePathStyle: true,
    };
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json) VALUES (?, ?)")
      .run(SETTING_KEYS.STORAGE_S3, JSON.stringify(s3Cfg));

    const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
    const methods: string[] = [];
    let denyHead = false;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(urlStr).pathname;
      const key = pathname.replace(/^\/site-assets\//, "");
      const method = init?.method ?? "GET";
      methods.push(method);

      if (method === "HEAD") {
        if (denyHead) {
          return new Response("Forbidden", { status: 403 });
        }
        const existing = objects.get(key);
        if (!existing) {
          return new Response(null, { status: 404 });
        }
        return new Response(null, {
          status: 200,
          headers: {
            "Content-Length": String(existing.bytes.byteLength),
            "Content-Type": existing.contentType,
          },
        });
      }

      if (method === "PUT") {
        const bodyBytes = init?.body ? new Uint8Array(init.body as ArrayBuffer) : new Uint8Array();
        const headers = new Headers(init?.headers);
        const contentType = headers.get("Content-Type") ?? "application/octet-stream";
        objects.set(key, { bytes: bodyBytes, contentType });
        return new Response(null, { status: 200 });
      }

      return new Response("Method Not Allowed", { status: 405 });
    }) as typeof fetch;

    const api = createApiApp({ declaredBindings: ["db"] });
    const uploadAsset = (bytes: BlobPart, filename: string, type: string) => {
      const form = new FormData();
      form.append("file", new File([bytes], filename, { type }));
      return api.fetch(
        new Request("https://example.test/v1/admin/assets/upload", {
          method: "POST",
          headers: { Authorization: authHeader },
          body: form,
        }),
        env,
      );
    };

    const res1 = await uploadAsset(TINY_PNG, "logo.png", "image/png");
    expect(res1.status).toBe(200);
    const json1 = (await res1.json()) as { url: string };
    expect(json1.url).toMatch(/^https:\/\/cdn\.example\.test\/_site\/[0-9a-f]{16}\.png$/);

    const res2 = await uploadAsset(TINY_PNG, "logo.png", "image/png");
    expect(res2.status).toBe(200);
    const json2 = (await res2.json()) as { url: string };
    expect(json2.url).toBe(json1.url);

    const svg1 = await uploadAsset(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
      "mark.svg",
      "image/svg+xml",
    );
    expect(svg1.status).toBe(200);
    const svgJson1 = (await svg1.json()) as { url: string };
    expect(svgJson1.url).toMatch(/^https:\/\/cdn\.example\.test\/_site\/[0-9a-f]{16}\.svg$/);

    const svg2 = await uploadAsset(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
      "mark.svg",
      "image/svg+xml",
    );
    expect(svg2.status).toBe(200);
    expect(((await svg2.json()) as { url: string }).url).toBe(svgJson1.url);

    expect(methods).toEqual(["HEAD", "PUT", "HEAD", "HEAD", "PUT", "HEAD"]);

    // When S3 HEAD is forbidden (403), upload gracefully falls back to PUT
    denyHead = true;
    const res3 = await uploadAsset(TINY_PNG, "logo.png", "image/png");
    expect(res3.status).toBe(200);
    expect(methods).toEqual(["HEAD", "PUT", "HEAD", "HEAD", "PUT", "HEAD", "HEAD", "PUT"]);
  });

  test("skips redundant D1 site_assets upsert on duplicate upload", async () => {
    const { sqlite, authHeader } = await setupD1OnlyEnv();
    const writes: string[] = [];
    const countedEnv = {
      DB: createTestD1(sqlite, (query) => {
        if (query.includes("INSERT INTO site_assets")) {
          writes.push(query);
        }
      }),
    } as unknown as RinEnv;
    const api = createApiApp({ declaredBindings: ["db"] });

    const upload = () => {
      const form = new FormData();
      form.append("file", new File([TINY_PNG], "logo.png", { type: "image/png" }));
      return api.fetch(
        new Request("https://example.test/v1/admin/assets/upload", {
          method: "POST",
          headers: { Authorization: authHeader },
          body: form,
        }),
        countedEnv,
      );
    };

    const first = await upload();
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { url: string };

    const second = await upload();
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { url: string };

    expect(secondJson.url).toBe(firstJson.url);
    expect(writes).toHaveLength(1);
    sqlite.close();
  });
});
