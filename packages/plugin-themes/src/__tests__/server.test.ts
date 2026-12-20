import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ThemeMetadata } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { Router, type ServerEnv } from "@openrin/server";
import { CACHE_SCOPE_HEADER } from "@openrin/server/cache-scope";
import { handleAppError } from "@openrin/server/errors";
import { ServerTiming } from "@openrin/server/timing";
import { createAdminThemeRoutes } from "../server.ts";

interface RecordedStatement {
  query: string;
  bound: unknown[];
}

function createTrackedD1(sqlite: Database): {
  db: D1Database;
  batchCalls: RecordedStatement[][];
  resetTracking: () => void;
} {
  const batchCalls: RecordedStatement[][] = [];
  const stmtMeta = new WeakMap<object, RecordedStatement>();

  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement => {
    const stmt: D1PreparedStatement = {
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
    } as unknown as D1PreparedStatement;
    stmtMeta.set(stmt, { query, bound });
    return stmt;
  };

  const db = {
    prepare: (query: string) => wrapStmt(query),
    dump: async () => new ArrayBuffer(0),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      batchCalls.push(stmts.map((s) => stmtMeta.get(s) ?? { query: "<unknown>", bound: [] }));
      return Promise.all(stmts.map((s) => s.all<T>()));
    },
    exec: async (query: string) => {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
    withSession: () => db,
  } as unknown as D1Database;

  return {
    db,
    batchCalls,
    resetTracking: () => {
      batchCalls.length = 0;
    },
  };
}

const TEST_THEMES: readonly ThemeMetadata[] = [
  {
    id: "classic",
    name: "Classic",
    version: "1.0.0",
    description: "Classic theme",
    settingsSchema: [
      { key: "accentColor", label: "Accent Color", type: "color", defaultValue: "#2563eb" },
      { key: "showToc", label: "Show TOC", type: "boolean", defaultValue: true },
    ],
  },
  {
    id: "minimal",
    name: "Minimal",
    version: "1.0.0",
    description: "Minimal theme",
    settingsSchema: [
      { key: "accentColor", label: "Accent Color", type: "color", defaultValue: "#111827" },
      { key: "compactMode", label: "Compact", type: "boolean", defaultValue: false },
    ],
  },
];

function setupTestRouter(themes: readonly ThemeMetadata[] = TEST_THEMES) {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const tracked = createTrackedD1(sqlite);
  const app = new Router<ServerEnv>();
  app.onError(handleAppError);
  app.use("*", async (c, next) => {
    c.set("rawDb", tracked.db);
    c.set("timing", new ServerTiming());
    c.set("user", {
      id: 1,
      username: "admin",
      displayName: "Admin",
      role: "admin",
      email: "admin@example.com",
      avatarUrl: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    } as never);
    await next();
  });
  app.route(
    "/v1/admin/theme",
    createAdminThemeRoutes(() => themes),
  );

  const patchTheme = (body: Record<string, unknown>) =>
    app.fetch(
      new Request("https://example.test/v1/admin/theme", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  return { sqlite, tracked, patchTheme };
}

describe("PATCH /v1/admin/theme incremental skip", () => {
  test("skips D1 write and cache_epoch bump and emits X-Rin-Cache-Scope: none on unchanged save", async () => {
    const { sqlite, tracked, patchTheme } = setupTestRouter();

    // Initial save writes both theme.active and theme.settings.classic + bumps cache.epoch to 2.
    const firstRes = await patchTheme({
      activeThemeId: "classic",
      themeSettings: { accentColor: "#2563eb", showToc: true },
    });
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get(CACHE_SCOPE_HEADER)).toBe("full");
    const firstBody = (await firstRes.json()) as {
      ok: boolean;
      activeThemeId: string;
      themeSettings: Record<string, unknown>;
      cacheEpoch: number;
    };
    expect(firstBody).toEqual({
      ok: true,
      activeThemeId: "classic",
      themeSettings: { accentColor: "#2563eb", showToc: true },
      cacheEpoch: 2,
    });
    expect(tracked.batchCalls.length).toBe(1);
    expect(tracked.batchCalls[0]?.map((s) => s.bound[0])).toEqual([
      SETTING_KEYS.THEME_ACTIVE,
      `${SETTING_KEYS.THEME_SETTINGS_PREFIX}classic`,
      SETTING_KEYS.CACHE_EPOCH,
    ]);

    // Unchanged save (including different key order & unknown extra keys stripped by sanitizer).
    tracked.resetTracking();
    const sameRes = await patchTheme({
      activeThemeId: "classic",
      themeSettings: { showToc: true, accentColor: "#2563eb", unknownKey: "ignored" },
    });
    expect(sameRes.status).toBe(200);
    expect(sameRes.headers.get(CACHE_SCOPE_HEADER)).toBe("none");
    const sameBody = (await sameRes.json()) as typeof firstBody;
    expect(sameBody).toEqual({
      ok: true,
      activeThemeId: "classic",
      themeSettings: { accentColor: "#2563eb", showToc: true },
      cacheEpoch: 2,
    });
    expect(tracked.batchCalls.length).toBe(0);

    const epochRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = ?")
      .get(SETTING_KEYS.CACHE_EPOCH) as { value_json: string } | undefined;
    expect(epochRow?.value_json).toBe("2");
  });

  test("writes only changed theme settings key when activeThemeId is unchanged", async () => {
    const { tracked, patchTheme } = setupTestRouter();

    await patchTheme({
      activeThemeId: "classic",
      themeSettings: { accentColor: "#2563eb", showToc: true },
    });

    tracked.resetTracking();
    const updateSettingsRes = await patchTheme({
      activeThemeId: "classic",
      themeSettings: { accentColor: "#dc2626", showToc: true },
    });
    expect(updateSettingsRes.status).toBe(200);
    expect(updateSettingsRes.headers.get(CACHE_SCOPE_HEADER)).toBe("full");
    const body = (await updateSettingsRes.json()) as {
      ok: boolean;
      activeThemeId: string;
      themeSettings: Record<string, unknown>;
      cacheEpoch: number;
    };
    expect(body).toEqual({
      ok: true,
      activeThemeId: "classic",
      themeSettings: { accentColor: "#dc2626", showToc: true },
      cacheEpoch: 3,
    });
    expect(tracked.batchCalls.length).toBe(1);
    expect(tracked.batchCalls[0]?.map((s) => s.bound[0])).toEqual([
      `${SETTING_KEYS.THEME_SETTINGS_PREFIX}classic`,
      SETTING_KEYS.CACHE_EPOCH,
    ]);
  });

  test("writes only theme.active when switching to a theme whose stored settings are unchanged", async () => {
    const { sqlite, tracked, patchTheme } = setupTestRouter();

    // Pre-populate minimal theme settings and set classic as active at epoch 4.
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
      .run(SETTING_KEYS.THEME_ACTIVE, JSON.stringify("classic"));
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
      .run(
        `${SETTING_KEYS.THEME_SETTINGS_PREFIX}minimal`,
        JSON.stringify({ accentColor: "#111827", compactMode: false }),
      );
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
      .run(SETTING_KEYS.CACHE_EPOCH, "4");

    const switchRes = await patchTheme({
      activeThemeId: "minimal",
      themeSettings: { accentColor: "#111827", compactMode: false },
    });
    expect(switchRes.status).toBe(200);
    expect(switchRes.headers.get(CACHE_SCOPE_HEADER)).toBe("full");
    const body = (await switchRes.json()) as {
      ok: boolean;
      activeThemeId: string;
      themeSettings: Record<string, unknown>;
      cacheEpoch: number;
    };
    expect(body).toEqual({
      ok: true,
      activeThemeId: "minimal",
      themeSettings: { accentColor: "#111827", compactMode: false },
      cacheEpoch: 5,
    });
    expect(tracked.batchCalls.length).toBe(1);
    expect(tracked.batchCalls[0]?.map((s) => s.bound[0])).toEqual([
      SETTING_KEYS.THEME_ACTIVE,
      SETTING_KEYS.CACHE_EPOCH,
    ]);
  });

  test("writes both keys when switching to a theme with no prior stored settings", async () => {
    const { tracked, patchTheme } = setupTestRouter();

    await patchTheme({
      activeThemeId: "classic",
      themeSettings: { accentColor: "#2563eb", showToc: true },
    });

    tracked.resetTracking();
    const switchRes = await patchTheme({
      activeThemeId: "minimal",
      themeSettings: { accentColor: "#111827", compactMode: false },
    });
    expect(switchRes.status).toBe(200);
    expect(switchRes.headers.get(CACHE_SCOPE_HEADER)).toBe("full");
    const body = (await switchRes.json()) as { cacheEpoch: number };
    expect(body.cacheEpoch).toBe(3);
    expect(tracked.batchCalls.length).toBe(1);
    expect(tracked.batchCalls[0]?.map((s) => s.bound[0])).toEqual([
      SETTING_KEYS.THEME_ACTIVE,
      `${SETTING_KEYS.THEME_SETTINGS_PREFIX}minimal`,
      SETTING_KEYS.CACHE_EPOCH,
    ]);
  });

  test("returns 404 for unregistered theme without writing D1", async () => {
    const { tracked, patchTheme } = setupTestRouter();

    const res = await patchTheme({
      activeThemeId: "nonexistent",
      themeSettings: {},
    });
    expect(res.status).toBe(404);
    expect(tracked.batchCalls.length).toBe(0);
  });
});
