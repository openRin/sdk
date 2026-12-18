import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AdminSettingsResponse,
  ApiErrorResponse,
  SiteBootstrapResponse,
} from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";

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

async function setupTestEnv(): Promise<{ sqlite: Database; env: RinEnv; authHeader: string }> {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const pat = "rin_pat_test_head_settings_token";
  const patHash = await sha256Hex(pat);
  sqlite
    .prepare(
      "INSERT INTO users (username, display_name, role, status) VALUES ('admin', 'Admin', 'admin', 'active')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO api_tokens (user_id, name, token_hash, prefix) VALUES (1, 'test', ?, 'rin_pat_')",
    )
    .run(patHash);

  return {
    sqlite,
    env: { DB: createTestD1(sqlite) } as unknown as RinEnv,
    authHeader: `Bearer ${pat}`,
  };
}

function readStoredHead(sqlite: Database): { value: string; isPublic: number } {
  const row = sqlite
    .prepare("SELECT value_json, is_public FROM site_settings WHERE key = ?")
    .get(SETTING_KEYS.SITE_HEAD) as { value_json: string; is_public: number } | undefined;
  expect(row).toBeDefined();
  return {
    value: JSON.parse(row!.value_json) as string,
    isPublic: row!.is_public,
  };
}

describe("admin settings siteHead API", () => {
  test("saves raw <head> HTML verbatim, returns it on admin/public endpoints, and scopes cache correctly", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv();
    const api = createApiApp();

    const headSnippet = [
      '<meta name="google-site-verification" content="abc123" />',
      '<link rel="preconnect" href="https://fonts.googleapis.com" />',
      "<style>:root { --custom-font: 'Inter', sans-serif; }</style>",
      '<script defer src="https://analytics.example.test/script.js" data-website-id="1"></script>',
    ].join("\n");

    const patchRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteHead: headSnippet }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    const stored = readStoredHead(sqlite);
    expect(stored.value).toBe(headSnippet);
    expect(stored.isPublic).toBe(1);

    // Re-saving unchanged siteHead must NOT trigger a full cache rebuild
    const unchangedRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteHead: headSnippet }),
      }),
      env,
    );
    expect(unchangedRes.status).toBe(200);
    expect(unchangedRes.headers.get("X-Rin-Cache-Scope")).toBe("none");

    // Admin settings returns siteHead verbatim
    const adminRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(adminRes.status).toBe(200);
    const adminSettings = (await adminRes.json()) as AdminSettingsResponse;
    expect(adminSettings.siteHead).toBe(headSnippet);

    // Public site bootstrap picks up siteHead via is_public = 1 fast-reader
    const siteRes = await api.fetch(new Request("https://example.test/v1/site"), env);
    expect(siteRes.status).toBe(200);
    const bootstrap = (await siteRes.json()) as SiteBootstrapResponse;
    expect(bootstrap.site.siteHead).toBe(headSnippet);

    // Clearing siteHead back to empty string emits full cache scope
    const clearRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteHead: "" }),
      }),
      env,
    );
    expect(clearRes.status).toBe(200);
    expect(clearRes.headers.get("X-Rin-Cache-Scope")).toBe("full");
    expect(readStoredHead(sqlite).value).toBe("");
  });

  test("rejects siteHead longer than 65536 chars with 400 VALIDATION_ERROR and accepts exactly 65536 chars", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv();
    const api = createApiApp();

    const oversized = "x".repeat(65537);
    const failRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteHead: oversized }),
      }),
      env,
    );
    expect(failRes.status).toBe(400);
    const errBody = (await failRes.json()) as ApiErrorResponse;
    expect(errBody.error.code).toBe("VALIDATION_ERROR");

    const prefix = '<meta name="verify" content="ok" /><!-- ';
    const suffix = " -->";
    const maxLenHead = `${prefix}${"a".repeat(65536 - prefix.length - suffix.length)}${suffix}`;
    expect(maxLenHead.length).toBe(65536);

    const okRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteHead: maxLenHead }),
      }),
      env,
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("X-Rin-Cache-Scope")).toBe("full");
    expect(readStoredHead(sqlite).value).toBe(maxLenHead);
  });
});
