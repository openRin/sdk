import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AdminBootstrapResponse,
  AdminSettingsResponse,
  SiteBootstrapResponse,
} from "@openrin/contracts";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import { resolveSettingsCacheScope } from "../routes/admin-settings.ts";
import { normalizeAdminMenuConfig } from "../routes/admin-settings-admin-menu.ts";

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

async function setupTestEnv(): Promise<{ env: RinEnv; authHeader: string }> {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const pat = "rin_pat_test_admin_menu_token";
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
    env: { DB: createTestD1(sqlite) } as unknown as RinEnv,
    authHeader: `Bearer ${pat}`,
  };
}

describe("admin settings adminMenu API", () => {
  test("resolveSettingsCacheScope returns none for adminMenu updates and null reset", () => {
    expect(resolveSettingsCacheScope({ adminMenu: [] })).toBe("none");
    expect(resolveSettingsCacheScope({ adminMenu: null })).toBe("none");
  });

  test("normalizeAdminMenuConfig enforces settings visibility, dedupes ids, and requires group labels", () => {
    const normalized = normalizeAdminMenuConfig([
      { id: "dashboard", kind: "item", visible: true },
      { id: "dashboard", kind: "item", visible: false },
      {
        id: "group:ops",
        kind: "group",
        label: "  运维  ",
        labels: { en: " Ops ", ja: "   " },
        visible: true,
        collapsed: true,
        children: [
          { id: "settings", kind: "item", visible: false },
          { id: "modules", kind: "item", visible: false },
        ],
      },
    ]);

    expect(normalized).toEqual([
      { id: "dashboard", kind: "item", visible: true },
      {
        id: "group:ops",
        kind: "group",
        label: "运维",
        labels: { en: "Ops" },
        visible: true,
        collapsed: true,
        children: [
          { id: "settings", kind: "item", visible: true },
          { id: "modules", kind: "item", visible: false },
        ],
      },
    ]);

    expect(() =>
      normalizeAdminMenuConfig([{ id: "group:empty", kind: "group", label: "  ", visible: true }]),
    ).toThrow();
  });

  test("reads, updates with new ETag and cacheScope=none, exposes on bootstrap, never leaks on public /site", async () => {
    const { env, authHeader } = await setupTestEnv();
    const app = createApiApp();

    const initialRes = await app.fetch(
      new Request("https://example.com/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(initialRes.status).toBe(200);
    const initialEtag = initialRes.headers.get("ETag");
    const initialBody = (await initialRes.json()) as AdminSettingsResponse;
    expect(initialBody.adminMenu).toBeNull();

    // Reject empty group label
    const badRes = await app.fetch(
      new Request("https://example.com/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          adminMenu: [{ id: "group:x", kind: "group", label: "", visible: true, children: [] }],
        }),
      }),
      env,
    );
    expect(badRes.status).toBe(400);

    // Save valid admin menu with settings: visible=false (must be coerced back to true)
    const saveRes = await app.fetch(
      new Request("https://example.com/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          adminMenu: [
            { id: "dashboard", kind: "item", visible: true },
            {
              id: "group:plugins",
              kind: "group",
              label: "常用插件",
              visible: true,
              collapsed: true,
              children: [{ id: "guestbook", kind: "item", visible: true }],
            },
            { id: "settings", kind: "item", visible: false },
          ],
        }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);
    expect(saveRes.headers.get("X-Rin-Cache-Scope")).toBe("none");

    // GET with old ETag must NOT return 304
    const afterRes = await app.fetch(
      new Request("https://example.com/v1/admin/settings", {
        headers: { Authorization: authHeader, "If-None-Match": initialEtag ?? "" },
      }),
      env,
    );
    expect(afterRes.status).toBe(200);
    expect(afterRes.headers.get("ETag")).not.toBe(initialEtag);
    const afterBody = (await afterRes.json()) as AdminSettingsResponse;
    expect(afterBody.adminMenu).toEqual([
      { id: "dashboard", kind: "item", visible: true },
      {
        id: "group:plugins",
        kind: "group",
        label: "常用插件",
        visible: true,
        collapsed: true,
        children: [{ id: "guestbook", kind: "item", visible: true }],
      },
      { id: "settings", kind: "item", visible: true },
    ]);

    // Exposed in /v1/admin/bootstrap
    const bootRes = await app.fetch(
      new Request("https://example.com/v1/admin/bootstrap", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(bootRes.status).toBe(200);
    const bootBody = (await bootRes.json()) as AdminBootstrapResponse;
    expect(bootBody.site.adminMenu).toHaveLength(3);

    // Never leaked on public /v1/site
    const siteRes = await app.fetch(new Request("https://example.com/v1/site"), env);
    expect(siteRes.status).toBe(200);
    const siteBody = (await siteRes.json()) as SiteBootstrapResponse;
    expect(siteBody.site as unknown as Record<string, unknown>).not.toHaveProperty("adminMenu");

    // Reset back to null
    const resetRes = await app.fetch(
      new Request("https://example.com/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ adminMenu: null }),
      }),
      env,
    );
    expect(resetRes.status).toBe(200);
    expect(resetRes.headers.get("X-Rin-Cache-Scope")).toBe("none");

    const finalRes = await app.fetch(
      new Request("https://example.com/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    const finalBody = (await finalRes.json()) as AdminSettingsResponse;
    expect(finalBody.adminMenu).toBeNull();
  });
});
