import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { SETTING_KEYS } from "@openrin/core";
import { applyPendingMigrations } from "@openrin/db/migrations";
import type { RinEnv, ServerEnv } from "../env.ts";
import { createHostServices } from "../host/plugin-services.ts";
import { Router } from "../host/router.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import { invalidateIsolateCache } from "../infra/isolate-cache.ts";
import { collectOrphanPluginData } from "../routes/admin-plugins-purge.ts";
import {
  invalidateMetaSettingCaches,
  readCachedMediaAndOptionalS3,
  serveBlobKey,
} from "../routes/meta-blob.ts";
import { handleQueue, handleScheduled } from "../runtime.ts";

interface QueryTrace {
  kind: "first" | "all" | "run" | "batch";
  sql: string;
  bindings?: unknown[];
}

function createTracingD1(sqlite: Database, trace: QueryTrace[]): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() => {
        trace.push({ kind: "first", sql: query, bindings: bound });
        return (
          (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null
        );
      },
      run: async () => {
        trace.push({ kind: "run", sql: query });
        sqlite.prepare(query).run(...(bound as SQLQueryBindings[]));
        return { success: true, results: [], meta: { changes: 1 } };
      },
      all: async <T = unknown>() => {
        trace.push({ kind: "all", sql: query });
        const results = sqlite.prepare(query).all(...(bound as SQLQueryBindings[])) as T[];
        return { success: true, results, meta: {} };
      },
      raw: async () => [],
    }) as unknown as D1PreparedStatement;

  const db: D1Database = {
    prepare: (q: string) => wrapStmt(q),
    dump: async () => new ArrayBuffer(0),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      const start = trace.length;
      const results: D1Result<T>[] = [];
      for (const s of stmts) {
        results.push(await s.all<T>());
      }
      const inner = trace.splice(start);
      trace.push({ kind: "batch", sql: inner.map((e) => e.sql).join(" || ") });
      return results;
    },
    exec: async (q: string) => {
      sqlite.exec(q);
      return { count: 0, duration: 0 };
    },
    withSession: () => db,
  } as unknown as D1Database;
  return db;
}

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

describe("server SQL & RTT optimizations", () => {
  test("admin-bootstrap batches SITE_SQL and d1_migrations into 1 batch for site:manage", async () => {
    const sqlite = new Database(":memory:");
    const trace: QueryTrace[] = [];
    const db = createTracingD1(sqlite, trace);
    await applyPendingMigrations(db);
    const adminPat = "rin_pat_sql_opt_admin";
    sqlite
      .prepare(
        "INSERT INTO users (username, display_name, role, status) VALUES ('a', 'A', 'admin', 'active')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix) VALUES (1, 't', ?, 'rin_pat_')",
      )
      .run(await sha256Hex(adminPat));

    const api = createApiApp();
    trace.length = 0;
    const res = await api.fetch(
      new Request("https://example.test/v1/admin/bootstrap", {
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      { DB: db } as unknown as RinEnv,
    );
    expect(res.status).toBe(200);
    const batches = trace.filter(
      (t) =>
        t.kind === "batch" && t.sql.includes("is_public = 1") && t.sql.includes("d1_migrations"),
    );
    expect(batches).toHaveLength(1);
    const body = (await res.json()) as { pendingMigrations?: { count: number } };
    expect(body.pendingMigrations?.count).toBe(0);
  });

  test("meta-blob combines r2.cache_config + storage.s3 and HEAD omits data_base64", async () => {
    const sqlite = new Database(":memory:");
    const trace: QueryTrace[] = [];
    const db = createTracingD1(sqlite, trace);
    await applyPendingMigrations(db);
    invalidateMetaSettingCaches();

    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0)")
      .run(
        SETTING_KEYS.R2_CACHE_CONFIG,
        JSON.stringify({ media: { policy: "public", maxAge: 1200 } }),
      );
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0)")
      .run(SETTING_KEYS.STORAGE_S3, JSON.stringify({ s3Bucket: "demo" }));
    sqlite
      .prepare(
        "INSERT INTO site_assets (key, content_type, data_base64, size_bytes, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        "_site/head-test.png",
        "image/png",
        Buffer.from(TINY_PNG).toString("base64"),
        TINY_PNG.byteLength,
        "2026-01-01T00:00:00.000Z",
      );

    trace.length = 0;
    const loaded = await readCachedMediaAndOptionalS3(db, true);
    expect(loaded.mediaCacheControl).toContain("1200");
    expect(loaded.s3?.s3Bucket).toBe("demo");
    expect(trace.filter((t) => t.sql.includes("site_settings"))).toHaveLength(1);
    expect(trace[0]?.sql).toContain("key IN (?, ?)");

    trace.length = 0;
    const headRes = await serveBlobKey(
      "_site/head-test.png",
      "HEAD",
      { DB: db } as unknown as ServerEnv["Bindings"],
      undefined,
      null,
    );
    expect(headRes?.status).toBe(200);
    expect(headRes?.headers.get("content-length")).toBe(String(TINY_PNG.byteLength));
    expect(trace[0]?.sql).not.toContain("data_base64");
    expect(trace[0]?.sql).toContain("SELECT content_type, size_bytes FROM site_assets");
  });

  test("admin-assets upload skips CREATE TABLE when site_assets exists", async () => {
    const sqlite = new Database(":memory:");
    const trace: QueryTrace[] = [];
    const db = createTracingD1(sqlite, trace);
    await applyPendingMigrations(db);
    const adminPat = "rin_pat_asset_no_ddl";
    sqlite
      .prepare(
        "INSERT INTO users (username, display_name, role, status) VALUES ('a', 'A', 'admin', 'active')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix) VALUES (1, 't', ?, 'rin_pat_')",
      )
      .run(await sha256Hex(adminPat));

    const api = createApiApp();
    const form = new FormData();
    form.append("file", new File([TINY_PNG], "logo.png", { type: "image/png" }));
    trace.length = 0;
    const res = await api.fetch(
      new Request("https://example.test/v1/admin/assets/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminPat}` },
        body: form,
      }),
      { DB: db } as unknown as RinEnv,
    );
    expect(res.status).toBe(200);
    expect(trace.some((t) => /CREATE TABLE/i.test(t.sql))).toBe(false);
  });

  test("collectOrphanPluginData performs 0 DB queries when preloaded counts/tables are provided", async () => {
    const sqlite = new Database(":memory:");
    const trace: QueryTrace[] = [];
    const db = createTracingD1(sqlite, trace);

    const orphans = await collectOrphanPluginData({
      rawDb: db,
      knownIds: new Set(["active-mod"]),
      configsMap: { "old-cfg": { x: 1 } },
      registeredTableRows: [{ plugin_id: "old-tbl", table_name: "plugin_old_tbl_items" }],
      sqliteTables: ["plugin_old_tbl_items", "site_settings"],
      pluginKvPluginIds: ["old-kv"],
      pluginKvCounts: new Map([["old-kv", 4]]),
      appliedMigrationNames: ["plugin:old-tbl:0001.sql", "plugin:old-tbl:0002.sql"],
    });

    expect(trace).toHaveLength(0);
    expect(orphans).toEqual([
      { pluginId: "old-cfg", tables: [], kvCount: 0, hasConfig: true, migrationCount: 0 },
      { pluginId: "old-kv", tables: [], kvCount: 4, hasConfig: false, migrationCount: 0 },
      {
        pluginId: "old-tbl",
        tables: ["plugin_old_tbl_items"],
        kvCount: 0,
        hasConfig: false,
        migrationCount: 2,
      },
    ]);
  });

  test("storageService.deleteObject skips STORAGE_S3 lookup when R2 is bound", async () => {
    const sqlite = new Database(":memory:");
    const trace: QueryTrace[] = [];
    const db = createTracingD1(sqlite, trace);
    let deletedKey = "";
    const env = {
      DB: db,
      MEDIA_BUCKET: {
        get: async () => null,
        put: async () => null,
        delete: async (key: string) => {
          deletedKey = key;
        },
      },
    } as unknown as RinEnv;
    const services = createHostServices(new Router(), {
      db,
      env,
      pluginConfigs: {},
      cronHandlers: new Map(),
      emailHandlers: new Map(),
      queueHandlers: new Map(),
      queueTaskMeta: new Map(),
      preParsers: [],
      postRenderers: [],
      bumpCacheEpoch: async () => 1,
      invalidateIsolate: () => {},
    });

    await services.storage.deleteObject("photos/old.png");
    expect(deletedKey).toBe("photos/old.png");
    expect(trace).toHaveLength(0);
  });

  test("handleScheduled and handleQueue reuse snapshot epoch without extra cache.epoch pre-read", async () => {
    const sqlite = new Database(":memory:");
    const trace: QueryTrace[] = [];
    const db = createTracingD1(sqlite, trace);
    await applyPendingMigrations(db);
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, '5', 1)")
      .run(SETTING_KEYS.CACHE_EPOCH);

    const env = { DB: db } as unknown as RinEnv;
    const ctx = {} as ExecutionContext;
    const dummyPlugin = {
      id: "ticker",
      defaultEnabled: true,
      manifest: {
        id: "ticker",
        name: "Ticker",
        description: "",
        defaultEnabled: true,
        slots: [],
      },
      load: () => ({
        id: "ticker",
        name: "Ticker",
        inject: ["cron", "queue"] as const,
        apply(pluginCtx: {
          require: (name: "cron" | "queue") => {
            register: (id: string, fn: () => Promise<void>) => () => void;
          };
          onDispose: (d: () => void) => void;
        }) {
          pluginCtx.onDispose(
            pluginCtx.require("cron").register("tick", async () => {
              sqlite
                .prepare("UPDATE site_settings SET value_json = '6' WHERE key = ?")
                .run(SETTING_KEYS.CACHE_EPOCH);
            }),
          );
          pluginCtx.onDispose(
            pluginCtx.require("queue").register("bump", async () => {
              sqlite
                .prepare("UPDATE site_settings SET value_json = '7' WHERE key = ?")
                .run(SETTING_KEYS.CACHE_EPOCH);
            }),
          );
        },
      }),
    };

    invalidateIsolateCache(db);
    trace.length = 0;
    const schedRes = await handleScheduled(
      {} as ScheduledController,
      env,
      ctx,
      [dummyPlugin as never],
      [],
      undefined,
      {
        resolveRoutePluginIds: () => [],
        eventSubscribers: {},
        cronPluginIds: ["ticker"],
        queuePluginIds: ["ticker"],
      },
    );
    expect(schedRes).toEqual({ invalidated: true, cacheEpoch: 6 });
    const preEpochReadsSched = trace.filter(
      (t) =>
        t.kind === "first" &&
        t.sql.includes("site_settings") &&
        !t.bindings?.includes(SETTING_KEYS.TASKS_RETENTION),
    );
    // Only the post-run epochAfter read should run as a standalone site_settings SELECT
    expect(preEpochReadsSched).toHaveLength(1);

    invalidateIsolateCache(db);
    trace.length = 0;
    const queueRes = await handleQueue(
      {
        messages: [
          {
            body: { type: "bump", data: {} },
            attempts: 1,
            ack: () => {},
            retry: () => {},
          },
        ],
      } as unknown as MessageBatch<unknown>,
      env,
      ctx,
      [dummyPlugin as never],
      [],
      undefined,
      {
        resolveRoutePluginIds: () => [],
        eventSubscribers: {},
        cronPluginIds: ["ticker"],
        queuePluginIds: ["ticker"],
      },
    );
    expect(queueRes).toEqual({ invalidated: true, cacheEpoch: 7 });
    const preEpochReadsQueue = trace.filter(
      (t) => t.kind === "first" && t.sql.includes("site_settings"),
    );
    expect(preEpochReadsQueue).toHaveLength(1);
  });
});
