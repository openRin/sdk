import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AdminBootstrapResponse,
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

  const pat = "rin_pat_test_variants_settings_token";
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

function readJsonSetting<T>(sqlite: Database, key: string): T | undefined {
  const row = sqlite.prepare("SELECT value_json FROM site_settings WHERE key = ?").get(key) as
    | { value_json: string }
    | undefined;
  return row ? (JSON.parse(row.value_json) as T) : undefined;
}

describe("admin settings favicon & avatar variants", () => {
  test("persists variants, exposes them on admin/site/bootstrap endpoints, and auto-clears on URL change or clear", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv();
    const api = createApiApp();

    const favVariants = {
      sm: "/blob/fav-32.webp",
      md: "/blob/fav-64.webp",
      apple: "/blob/fav-180.webp",
    };
    const avatarVariants = {
      sm: "/blob/avatar-64.webp",
      md: "/blob/avatar-128.webp",
    };

    const saveRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          siteFavicon: "/blob/fav-180.webp",
          siteFaviconVariants: favVariants,
          siteAvatar: "/blob/avatar-128.webp",
          siteAvatarVariants: avatarVariants,
        }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);
    expect(saveRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    // Admin settings, public site, and admin bootstrap all expose variants
    const adminRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    const adminSettings = (await adminRes.json()) as AdminSettingsResponse;
    expect(adminSettings.siteFaviconVariants).toEqual(favVariants);
    expect(adminSettings.siteAvatarVariants).toEqual(avatarVariants);

    const siteRes = await api.fetch(new Request("https://example.test/v1/site"), env);
    const siteBootstrap = (await siteRes.json()) as SiteBootstrapResponse;
    expect(siteBootstrap.site.siteFaviconVariants).toEqual(favVariants);
    expect(siteBootstrap.site.siteAvatarVariants).toEqual(avatarVariants);

    const bootRes = await api.fetch(
      new Request("https://example.test/v1/admin/bootstrap", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    const adminBoot = (await bootRes.json()) as AdminBootstrapResponse;
    expect(adminBoot.site.siteFaviconVariants).toEqual(favVariants);

    // Updating siteFavicon to same URL without variants keeps existing variants
    await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteFavicon: "/blob/fav-180.webp" }),
      }),
      env,
    );
    expect(readJsonSetting(sqlite, SETTING_KEYS.SITE_FAVICON_VARIANTS)).toEqual(favVariants);

    // Changing siteFavicon to a new URL without supplying variants auto-clears variants
    await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteFavicon: "/blob/new-fav.svg" }),
      }),
      env,
    );
    expect(readJsonSetting(sqlite, SETTING_KEYS.SITE_FAVICON_VARIANTS)).toEqual({});

    // Clearing siteAvatar to "" auto-clears siteAvatarVariants even if stale variants are passed
    await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteAvatar: "", siteAvatarVariants: avatarVariants }),
      }),
      env,
    );
    expect(readJsonSetting(sqlite, SETTING_KEYS.SITE_AVATAR_VARIANTS)).toEqual({});
  });

  test("rejects variant URLs exceeding 512 chars", async () => {
    const { env, authHeader } = await setupTestEnv();
    const api = createApiApp();
    const res = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          siteFavicon: "/blob/fav.webp",
          siteFaviconVariants: { sm: `https://example.test/${"x".repeat(520)}.webp` },
        }),
      }),
      env,
    );
    expect(res.status).toBe(400);
    const err = (await res.json()) as ApiErrorResponse;
    expect(err.error.code).toBe("VALIDATION_ERROR");
  });

  test("persists site.blurhash_enabled as public setting and defaults to true", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv();
    const api = createApiApp();

    const initialSite = (await (
      await api.fetch(new Request("https://example.test/v1/site"), env)
    ).json()) as SiteBootstrapResponse;
    expect(initialSite.site.blurhashEnabled).toBe(true);

    const saveRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ blurhashEnabled: false }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);
    expect(saveRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    const row = sqlite
      .prepare("SELECT value_json, is_public FROM site_settings WHERE key = ?")
      .get(SETTING_KEYS.SITE_BLURHASH_ENABLED) as
      | { value_json: string; is_public: number }
      | undefined;
    expect(row).toEqual({ value_json: "false", is_public: 1 });

    const adminSettings = (await (
      await api.fetch(
        new Request("https://example.test/v1/admin/settings", {
          headers: { Authorization: authHeader },
        }),
        env,
      )
    ).json()) as AdminSettingsResponse;
    expect(adminSettings.blurhashEnabled).toBe(false);

    const updatedSite = (await (
      await api.fetch(new Request("https://example.test/v1/site"), env)
    ).json()) as SiteBootstrapResponse;
    expect(updatedSite.site.blurhashEnabled).toBe(false);
  });
});
