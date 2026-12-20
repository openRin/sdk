import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import { resolveSettingsCacheScope } from "../routes/admin-settings.ts";
import { createPublicMetaApp } from "../routes/meta.ts";

function createTestD1(sqlite: Database): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() =>
        (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null,
      run: async () => {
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
    withSession: () => createTestD1(sqlite),
  } as unknown as D1Database;
}

async function setupD1OnlyEnv(): Promise<{
  env: RinEnv;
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
});
