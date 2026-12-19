import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminBootstrapResponse, FeatureManifest, ThemeMetadata } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "../env.ts";
import { createApiApp, getHostForApp, type RegisteredServerPluginEntry } from "../index.ts";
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

const TEST_THEMES: readonly ThemeMetadata[] = [
  {
    id: "classic",
    name: "Classic",
    version: "1.0.0",
    description: "Heavy theme metadata with settings schema",
    author: "OpenRin",
    settingsSchema: [],
  } as unknown as ThemeMetadata,
];

const TEST_MANIFESTS: readonly FeatureManifest[] = [
  {
    id: "admin-console",
    name: "Admin Console",
    description: "Very long description omitted from bootstrap",
    defaultEnabled: true,
    locked: true,
    slots: [],
  },
  {
    id: "friends",
    name: "Friends",
    description: "Blogroll description omitted from bootstrap",
    i18n: { "zh-CN": { name: "友链", description: "友情链接" } },
    defaultEnabled: true,
    slots: [],
  },
];

const TEST_PLUGINS: readonly RegisteredServerPluginEntry[] = [
  {
    id: "friends",
    defaultEnabled: true,
    manifest: TEST_MANIFESTS[1]!,
    load: () => ({
      id: "friends",
      name: "Friends",
      apply: () => {},
    }),
    migrations: [
      {
        name: "0001_friends_test.sql",
        sql: "CREATE TABLE IF NOT EXISTS friend_links (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);",
        ownedTables: ["friend_links"],
      },
    ],
  },
];

function createTestApp() {
  const api = createApiApp({
    themes: TEST_THEMES,
    featureManifests: TEST_MANIFESTS,
    plugins: TEST_PLUGINS,
  });
  getHostForApp(api)!.resources.register("friends", {
    id: "links",
    label: "Friend Links",
    permission: "site:manage",
    source: { kind: "d1-table", table: "friend_links", primaryKey: "id" },
    columns: [{ key: "name", label: "Name" }],
  });
  return api;
}

async function setupEnv() {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const insertSetting = (key: string, val: unknown, isPublic = 1) => {
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run(key, JSON.stringify(val), isPublic, "2026-01-01T00:00:00.000Z");
  };
  insertSetting(SETTING_KEYS.SITE_INITIALIZED, true);
  insertSetting(SETTING_KEYS.SITE_NAME, "Rin Demo");
  insertSetting(SETTING_KEYS.SITE_FAVICON, "/favicon.ico");
  insertSetting(SETTING_KEYS.THEME_ACTIVE, "classic");
  insertSetting(SETTING_KEYS.CACHE_EPOCH, 7);
  insertSetting(SETTING_KEYS.SITE_NAVIGATION, [
    { id: "home", kind: "builtin", target: "home", visible: true, icon: "<svg>huge</svg>" },
  ]);

  const tokens = {
    admin: "rin_pat_bootstrap_admin",
    author: "rin_pat_bootstrap_author",
    member: "rin_pat_bootstrap_member",
  };

  for (const [role, token] of Object.entries(tokens)) {
    const res = sqlite
      .prepare(
        "INSERT INTO users (username, display_name, role, status) VALUES (?, ?, ?, 'active')",
      )
      .run(role, `${role} User`, role);
    const hash = await sha256Hex(token);
    sqlite
      .prepare(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix) VALUES (?, 'test', ?, 'rin_pat_')",
      )
      .run(Number(res.lastInsertRowid), hash);
  }

  return {
    env: { DB: createTestD1(sqlite) } as unknown as RinEnv,
    tokens,
  };
}

describe("GET /v1/admin/bootstrap", () => {
  test("returns slim public payload with private, no-store when unauthenticated", async () => {
    const { env } = await setupEnv();
    const api = createTestApp();

    const res = await api.fetch(new Request("https://example.test/v1/admin/bootstrap"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const body = (await res.json()) as AdminBootstrapResponse & Record<string, unknown>;
    expect(body.initialized).toBe(true);
    expect(body.user).toBeNull();
    expect(body.permissions).toEqual([]);
    expect(body.site).toEqual({
      siteName: "Rin Demo",
      siteFavicon: "/favicon.ico",
      modules: { "admin-console": true, friends: true },
      cacheEpoch: 7,
      activeThemeId: "classic",
      timezone: "Asia/Shanghai",
    });

    // Heavy payloads must NEVER be included
    expect(body).not.toHaveProperty("themes");
    expect(body).not.toHaveProperty("navigation");
    expect(body).not.toHaveProperty("moduleManifests");
    expect(body.site as unknown as Record<string, unknown>).not.toHaveProperty("navigation");

    // Admin-only fields omitted for anonymous requests
    expect(body.resourceManifests).toBeUndefined();
    expect(body.pendingMigrations).toBeUndefined();
    expect(body.moduleLabels).toBeUndefined();
  });

  test("includes resourceManifests, localized moduleLabels, and pendingMigrations for admin", async () => {
    const { env, tokens } = await setupEnv();
    const api = createTestApp();

    const res = await api.fetch(
      new Request("https://example.test/v1/admin/bootstrap", {
        headers: {
          Authorization: `Bearer ${tokens.admin}`,
          "X-Rin-Locale": "zh-CN",
        },
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const body = (await res.json()) as AdminBootstrapResponse & Record<string, unknown>;
    expect(body.initialized).toBe(true);
    expect(body.user?.role).toBe("admin");
    expect(body.permissions).toContain("site:manage");
    expect(body.site.siteName).toBe("Rin Demo");
    expect(body.site.activeThemeId).toBe("classic");

    // Heavy payloads excluded
    expect(body).not.toHaveProperty("themes");
    expect(body).not.toHaveProperty("navigation");
    expect(body).not.toHaveProperty("moduleManifests");

    // Resource manifests included with same shape as /admin/resources/manifest
    expect(Array.isArray(body.resourceManifests)).toBe(true);
    expect((body.resourceManifests as Array<{ id: string }>).some((r) => r.id === "links")).toBe(
      true,
    );

    // Lightweight localized module labels included
    expect(body.moduleLabels?.friends).toBe("友链");
    expect(body.moduleLabels?.["admin-console"]).toBe("Admin Console");

    // Pending migrations included for site:manage
    expect(body.pendingMigrations).toBeDefined();
    expect(body.pendingMigrations?.count).toBe(body.pendingMigrations?.names.length);
    expect(body.pendingMigrations?.names).toContain("plugin:friends:0001_friends_test.sql");
  });

  test("gates pendingMigrations on site:manage and omits admin fields for zero-permission members", async () => {
    const { env, tokens } = await setupEnv();
    const api = createTestApp();

    const authorRes = await api.fetch(
      new Request("https://example.test/v1/admin/bootstrap", {
        headers: { Authorization: `Bearer ${tokens.author}` },
      }),
      env,
    );
    expect(authorRes.status).toBe(200);
    const authorBody = (await authorRes.json()) as AdminBootstrapResponse;
    expect(authorBody.user?.role).toBe("author");
    expect(authorBody.permissions).toContain("media:upload");
    expect(authorBody.permissions).not.toContain("site:manage");
    expect(Array.isArray(authorBody.resourceManifests)).toBe(true);
    expect(authorBody.moduleLabels).toBeDefined();
    expect(authorBody.pendingMigrations).toBeUndefined();

    const memberRes = await api.fetch(
      new Request("https://example.test/v1/admin/bootstrap", {
        headers: { Authorization: `Bearer ${tokens.member}` },
      }),
      env,
    );
    expect(memberRes.status).toBe(200);
    const memberBody = (await memberRes.json()) as AdminBootstrapResponse;
    expect(memberBody.user?.role).toBe("member");
    expect(memberBody.permissions).toEqual([]);
    expect(memberBody.resourceManifests).toBeUndefined();
    expect(memberBody.moduleLabels).toBeUndefined();
    expect(memberBody.pendingMigrations).toBeUndefined();
  });

  test("keeps existing /v1/site and /v1/admin/resources/manifest endpoints intact", async () => {
    const { env, tokens } = await setupEnv();
    const api = createTestApp();

    const siteRes = await api.fetch(new Request("https://example.test/v1/site"), env);
    expect(siteRes.status).toBe(200);
    const siteBody = (await siteRes.json()) as { themes: ThemeMetadata[] };
    expect(siteBody.themes).toHaveLength(1);

    const manifestRes = await api.fetch(
      new Request("https://example.test/v1/admin/resources/manifest", {
        headers: { Authorization: `Bearer ${tokens.admin}` },
      }),
      env,
    );
    expect(manifestRes.status).toBe(200);
    const manifestBody = (await manifestRes.json()) as { resources: Array<{ id: string }> };
    expect(manifestBody.resources.some((r) => r.id === "links")).toBe(true);
  });
});
