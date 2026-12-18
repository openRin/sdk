import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminSettingsResponse, BuiltinNavItemDTO } from "@openrin/contracts";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import { resolveSettingsCacheScope } from "../routes/admin-settings.ts";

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

  const pat = "rin_pat_test_nav_settings_token";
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

const SAMPLE_BUILTINS: BuiltinNavItemDTO[] = [
  { target: "/", path: "/", labels: { "zh-CN": "首页", en: "Home" }, defaultLabel: "首页" },
  {
    target: "/friends",
    path: "/friends",
    labels: { "zh-CN": "友链", en: "Friends" },
    defaultLabel: "友链",
  },
];

describe("admin settings navigation API", () => {
  test("resolveSettingsCacheScope returns full for navigation updates and null reset", () => {
    expect(resolveSettingsCacheScope({ navigation: [] })).toBe("full");
    expect(resolveSettingsCacheScope({ navigation: null })).toBe("full");
  });

  test("reads builtinNavItems, saves normalized navigation, rejects unsafe/empty items, and resets to null", async () => {
    const { env, authHeader } = await setupTestEnv();
    const api = createApiApp({
      getBuiltinNavItems: () => SAMPLE_BUILTINS,
    });

    const getInitial = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(getInitial.status).toBe(200);
    const initialBody = (await getInitial.json()) as AdminSettingsResponse;
    expect(initialBody.navigation).toBeNull();
    expect(initialBody.builtinNavItems).toEqual(SAMPLE_BUILTINS);
    const initialEtag = getInitial.headers.get("etag");
    expect(initialEtag).toBeTruthy();

    // Reject javascript: XSS href
    const xssRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          navigation: [
            {
              id: "bad-1",
              kind: "custom",
              href: "javascript:alert(1)",
              label: "XSS",
              visible: true,
            },
          ],
        }),
      }),
      env,
    );
    expect(xssRes.status).toBe(400);

    // Reject protocol-relative // href
    const protoRelRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          navigation: [
            {
              id: "bad-2",
              kind: "custom",
              href: "//evil.test",
              label: "ProtoRel",
              visible: true,
            },
          ],
        }),
      }),
      env,
    );
    expect(protoRelRes.status).toBe(400);

    // Reject custom item missing label and labels
    const emptyLabelRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          navigation: [
            {
              id: "bad-3",
              kind: "custom",
              href: "/about",
              label: "   ",
              visible: true,
            },
          ],
        }),
      }),
      env,
    );
    expect(emptyLabelRes.status).toBe(400);

    // Save valid navigation config
    const saveRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          navigation: [
            {
              id: "home",
              kind: "builtin",
              target: "/",
              labels: { en: "Start", "zh-CN": "" },
              visible: true,
            },
            {
              id: "about",
              kind: "custom",
              href: "/about/",
              labels: { "zh-CN": "关于", en: "About" },
              visible: true,
              external: false,
            },
            {
              id: "github",
              kind: "custom",
              href: "https://github.com/openRin",
              label: "GitHub",
              visible: true,
              external: true,
            },
          ],
        }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);
    expect(saveRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    const getSaved = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(getSaved.status).toBe(200);
    const savedBody = (await getSaved.json()) as AdminSettingsResponse;
    expect(savedBody.navigation).toEqual([
      {
        id: "home",
        kind: "builtin",
        target: "/",
        labels: { en: "Start" },
        visible: true,
      },
      {
        id: "about",
        kind: "custom",
        href: "/about",
        labels: { "zh-CN": "关于", en: "About" },
        visible: true,
        external: false,
      },
      {
        id: "github",
        kind: "custom",
        href: "https://github.com/openRin",
        label: "GitHub",
        visible: true,
        external: true,
      },
    ]);

    // Reset navigation back to null
    const resetRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ navigation: null }),
      }),
      env,
    );
    expect(resetRes.status).toBe(200);
    expect(resetRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    const getReset = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    const resetBody = (await getReset.json()) as AdminSettingsResponse;
    expect(resetBody.navigation).toBeNull();
  });
});
