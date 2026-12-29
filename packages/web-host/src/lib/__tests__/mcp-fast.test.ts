import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RegisteredServerPluginEntry, RinEnv, ServerEnv } from "@openrin/server";
import { getAuthCacheEpoch, invalidateAuthCache } from "@openrin/server/auth";
import { authServerPlugin } from "../../../../plugin-auth/src/server.ts";
import { handleApiRequest } from "../../handlers/api.ts";
import {
  handleMcpFastRequest,
  invalidateMcpFastAuthCache,
  MAX_MCP_REQUEST_BYTES,
  shouldTouchPat,
} from "../../handlers/mcp-fast.ts";
import { invalidateIsolateCaches } from "../../lib/isolate-cache.ts";
import { setWorkerAppConfig } from "../../runtime-config.ts";

describe("mcp-fast PAT last_used throttle cache", () => {
  test("throttles touches within 60s and allows again after TTL expires", () => {
    const d1 = {} as D1Database;
    const base = 1_000_000;

    expect(shouldTouchPat(d1, 1, base)).toBe(true);
    expect(shouldTouchPat(d1, 1, base + 59_999)).toBe(false);
    expect(shouldTouchPat(d1, 1, base + 60_000)).toBe(true);
    expect(shouldTouchPat(d1, 1, base + 60_001)).toBe(false);
  });

  test("evicts expired entries before active ones when hitting the 256 entry bound", () => {
    const d1 = {} as D1Database;
    const base = 2_000_000;

    // Insert 10 entries that will expire by base + 65_000
    for (let id = 1; id <= 10; id++) {
      expect(shouldTouchPat(d1, id, base)).toBe(true);
    }
    // Insert 246 active entries at base + 10_000 (total = 256)
    for (let id = 11; id <= 256; id++) {
      expect(shouldTouchPat(d1, id, base + 10_000)).toBe(true);
    }

    // At base + 65_000, ids 1..10 are expired while ids 11..256 are still within 60s TTL.
    // Adding id 257 must evict expired ids without dropping active id 11.
    expect(shouldTouchPat(d1, 257, base + 65_000)).toBe(true);
    expect(shouldTouchPat(d1, 11, base + 65_000)).toBe(false);
    expect(shouldTouchPat(d1, 1, base + 65_000)).toBe(true);
  });

  test("evicts oldest active entries when all 256 entries are still within TTL", () => {
    const d1 = {} as D1Database;
    const base = 3_000_000;

    for (let id = 1; id <= 256; id++) {
      expect(shouldTouchPat(d1, id, base)).toBe(true);
    }
    // Insert 257 while all 256 are fresh -> id 1 must be evicted as oldest
    expect(shouldTouchPat(d1, 257, base + 1_000)).toBe(true);
    // id 2 is still cached, id 1 was evicted so it touches again
    expect(shouldTouchPat(d1, 2, base + 1_000)).toBe(false);
    expect(shouldTouchPat(d1, 1, base + 1_000)).toBe(true);
  });
});

async function sha256(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Buffer.from(digest).toString("hex");
}

function createMcpMockD1(sqlite: Database) {
  let batchReads = 0;
  const wrap = (sql: string, params: unknown[] = []) => ({
    bind: (...next: unknown[]) => wrap(sql, next),
    all: async <T = unknown>() => ({
      success: true,
      results: sqlite.query(sql).all(...(params as [])) as T[],
      meta: {},
    }),
    run: async () => {
      sqlite.query(sql).run(...(params as []));
      return { success: true, results: [], meta: {} };
    },
  });
  const db = {
    prepare: (sql: string) => wrap(sql),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      batchReads += 1;
      return Promise.all(stmts.map((s) => s.all<T>()));
    },
    withSession: () => db,
  } as unknown as D1Database;
  return { db, getBatchReads: () => batchReads };
}

describe("mcp-fast 15s bounded PAT + modules.states cache", () => {
  afterEach(() => {
    invalidateMcpFastAuthCache();
  });

  test("caches valid PAT lookup for 15s, skips caching invalid tokens, and honors RIN_FORCE_PLUGINS", async () => {
    setWorkerAppConfig({
      aotDispatch: {
        resolveRoutePluginIds: () => ["mcp"],
        eventSubscribers: {},
        cronPluginIds: [],
        queuePluginIds: [],
      },
    } as never);

    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, status TEXT);
      CREATE TABLE api_tokens (id INTEGER PRIMARY KEY, user_id INTEGER, token_hash TEXT, expires_at TEXT, last_used_at TEXT);
      CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT);
    `);
    const validToken = "rin_pat_valid_mcp_cache_test";
    const badToken = "rin_pat_invalid_mcp_cache_test";
    sqlite.prepare("INSERT INTO users (id, role, status) VALUES (1, 'admin', 'active')").run();
    sqlite
      .prepare(
        "INSERT INTO api_tokens (id, user_id, token_hash, expires_at) VALUES (1, 1, ?, NULL)",
      )
      .run(await sha256(validToken));
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json) VALUES ('modules.states', '{\"mcp\":true}')",
      )
      .run();

    const { db, getBatchReads } = createMcpMockD1(sqlite);
    const makeReq = (tok: string) =>
      new Request("https://example.test/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tok}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });

    // 1st valid call queries DB
    const r1 = await handleMcpFastRequest(makeReq(validToken), { DB: db } as unknown as RinEnv);
    expect(r1.status).toBe(200);
    expect(getBatchReads()).toBe(1);

    // 2nd valid call within 15s hits cache (0 batch reads)
    const r2 = await handleMcpFastRequest(makeReq(validToken), { DB: db } as unknown as RinEnv);
    expect(r2.status).toBe(200);
    expect(getBatchReads()).toBe(1);

    // Invalid token is NEVER cached
    const b1 = await handleMcpFastRequest(makeReq(badToken), { DB: db } as unknown as RinEnv);
    const b2 = await handleMcpFastRequest(makeReq(badToken), { DB: db } as unknown as RinEnv);
    expect(b1.status).toBe(401);
    expect(b2.status).toBe(401);
    expect(getBatchReads()).toBe(3);

    // Disabled mcp in cached modules.states returns 404 unless RIN_FORCE_PLUGINS enables it
    sqlite
      .prepare(
        "UPDATE site_settings SET value_json = '{\"mcp\":false}' WHERE key = 'modules.states'",
      )
      .run();
    invalidateMcpFastAuthCache(db);
    const d1Res = await handleMcpFastRequest(makeReq(validToken), { DB: db } as unknown as RinEnv);
    expect(d1Res.status).toBe(404);
    const forcedRes = await handleMcpFastRequest(makeReq(validToken), {
      DB: db,
      RIN_FORCE_PLUGINS: "mcp",
    } as unknown as RinEnv);
    expect(forcedRes.status).toBe(200);
    expect(getBatchReads()).toBe(4);
  });

  test("invalidateAuthCache(db) and invalidateIsolateCaches() immediately invalidate mcpAuthCacheByDb", async () => {
    setWorkerAppConfig({
      aotDispatch: {
        resolveRoutePluginIds: () => ["mcp"],
        eventSubscribers: {},
        cronPluginIds: [],
        queuePluginIds: [],
      },
    } as never);

    const setupDb = async (token: string) => {
      const sqlite = new Database(":memory:");
      sqlite.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, status TEXT);
        CREATE TABLE api_tokens (id INTEGER PRIMARY KEY, user_id INTEGER, token_hash TEXT, expires_at TEXT, last_used_at TEXT);
        CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT);
      `);
      sqlite.prepare("INSERT INTO users (id, role, status) VALUES (1, 'admin', 'active')").run();
      sqlite
        .prepare(
          "INSERT INTO api_tokens (id, user_id, token_hash, expires_at) VALUES (1, 1, ?, NULL)",
        )
        .run(await sha256(token));
      sqlite
        .prepare(
          "INSERT INTO site_settings (key, value_json) VALUES ('modules.states', '{\"mcp\":true}')",
        )
        .run();
      return { sqlite, ...createMcpMockD1(sqlite) };
    };

    const tok1 = "rin_pat_auth_invalidate_db1";
    const tok2 = "rin_pat_auth_invalidate_db2";
    const s1 = await setupDb(tok1);
    const s2 = await setupDb(tok2);

    const makeReq = (tok: string) =>
      new Request("https://example.test/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });

    // Warm both DBs
    expect(
      (await handleMcpFastRequest(makeReq(tok1), { DB: s1.db } as unknown as RinEnv)).status,
    ).toBe(200);
    expect(
      (await handleMcpFastRequest(makeReq(tok2), { DB: s2.db } as unknown as RinEnv)).status,
    ).toBe(200);
    expect(s1.getBatchReads()).toBe(1);
    expect(s2.getBatchReads()).toBe(1);

    // Revoke token in DB1 and invalidate via @openrin/server/auth invalidateAuthCache(db1)
    s1.sqlite.prepare("DELETE FROM api_tokens WHERE id = 1").run();
    invalidateAuthCache(s1.db);

    // DB1 must immediately reject with 401 (cache cleared), while DB2 stays cached (0 extra reads)
    expect(
      (await handleMcpFastRequest(makeReq(tok1), { DB: s1.db } as unknown as RinEnv)).status,
    ).toBe(401);
    expect(
      (await handleMcpFastRequest(makeReq(tok2), { DB: s2.db } as unknown as RinEnv)).status,
    ).toBe(200);
    expect(s1.getBatchReads()).toBe(2);
    expect(s2.getBatchReads()).toBe(1);

    // invalidateIsolateCaches() clears all remaining DBs in mcpAuthCacheByDb
    s2.sqlite.prepare("UPDATE users SET status = 'disabled' WHERE id = 1").run();
    invalidateIsolateCaches();
    expect(
      (await handleMcpFastRequest(makeReq(tok2), { DB: s2.db } as unknown as RinEnv)).status,
    ).toBe(401);
    expect(s2.getBatchReads()).toBe(2);
  });

  test("in-flight mcp-fast lookup does not populate stale entry if invalidated mid-query", async () => {
    setWorkerAppConfig({
      aotDispatch: {
        resolveRoutePluginIds: () => ["mcp"],
        eventSubscribers: {},
        cronPluginIds: [],
        queuePluginIds: [],
      },
    } as never);

    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, status TEXT);
      CREATE TABLE api_tokens (id INTEGER PRIMARY KEY, user_id INTEGER, token_hash TEXT, expires_at TEXT, last_used_at TEXT);
      CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT);
    `);
    const token = "rin_pat_inflight_race_test";
    sqlite.prepare("INSERT INTO users (id, role, status) VALUES (1, 'admin', 'active')").run();
    sqlite
      .prepare(
        "INSERT INTO api_tokens (id, user_id, token_hash, expires_at) VALUES (1, 1, ?, NULL)",
      )
      .run(await sha256(token));
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json) VALUES ('modules.states', '{\"mcp\":true}')",
      )
      .run();

    const base = createMcpMockD1(sqlite);
    let racedOnce = false;
    const racingDb = {
      ...base.db,
      batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
        const result = await base.db.batch<T>(stmts);
        if (!racedOnce) {
          racedOnce = true;
          sqlite.prepare("DELETE FROM api_tokens WHERE id = 1").run();
          invalidateAuthCache(racingDb);
        }
        return result;
      },
      withSession: () => racingDb,
    } as unknown as D1Database;

    const makeReq = () =>
      new Request("https://example.test/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });

    // First request resolves from pre-revocation snapshot, but must NOT cache due to epoch bump
    expect(
      (await handleMcpFastRequest(makeReq(), { DB: racingDb } as unknown as RinEnv)).status,
    ).toBe(200);
    // Second request must hit DB and observe the revocation (401)
    expect(
      (await handleMcpFastRequest(makeReq(), { DB: racingDb } as unknown as RinEnv)).status,
    ).toBe(401);
    expect(base.getBatchReads()).toBe(2);
  });
});

function createFullD1(sqlite: Database): { db: D1Database; getBatchReads: () => number } {
  let batchReads = 0;
  const wrap = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...next: unknown[]) => wrap(sql, next),
      first: async <T = unknown>() =>
        (sqlite.prepare(sql).get(...(params as [])) as T | undefined) ?? null,
      run: async () => {
        sqlite.prepare(sql).run(...(params as []));
        return { success: true, results: [], meta: { changes: 1 } };
      },
      all: async <T = unknown>() => ({
        success: true,
        results: sqlite.prepare(sql).all(...(params as [])) as T[],
        meta: {},
      }),
      raw: async () => [],
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare: (sql: string) => wrap(sql),
    dump: async () => new ArrayBuffer(0),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      batchReads += 1;
      return Promise.all(stmts.map((s) => s.all<T>()));
    },
    exec: async (sql: string) => {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
    withSession: () => db,
  } as unknown as D1Database;
  return { db, getBatchReads: () => batchReads };
}

describe("api.ts + plugin-auth cache invalidation preserves cacheScope=none and invalidates mcp-fast", () => {
  afterEach(() => {
    invalidateMcpFastAuthCache();
    invalidateIsolateCaches();
  });

  test("revoking PAT or disabling/deleting user via API (cacheScope=none) immediately invalidates mcpAuthCacheByDb", async () => {
    const customPlugin = defineServerPlugin({
      id: "test-custom-none-mutator",
      inject: { required: ["router"] },
      apply(ctx) {
        const router = ctx.require("router");
        const sub = new Router<ServerEnv>();
        sub.post("/:id", async (c) => {
          const id = Number(c.req.param("id"));
          await c.get("db").prepare("DELETE FROM api_tokens WHERE id = ?").bind(id).run();
          return c.json({ ok: true });
        });
        ctx.onDispose(router.route("/v1/custom-revoke", sub));
      },
    });

    const authEntry: RegisteredServerPluginEntry = {
      id: "auth",
      defaultEnabled: true,
      locked: false,
      manifest: {
        id: "auth",
        name: "auth",
        description: "",
        defaultEnabled: true,
        locked: false,
        slots: [],
      },
      load: () => authServerPlugin,
    };
    const customEntry: RegisteredServerPluginEntry = {
      id: "test-custom-none-mutator",
      defaultEnabled: true,
      locked: false,
      manifest: {
        id: "test-custom-none-mutator",
        name: "test-custom-none-mutator",
        description: "",
        defaultEnabled: true,
        locked: false,
        slots: [],
      },
      load: () => customPlugin,
    };

    setWorkerAppConfig({
      themes: [],
      themeMetadata: [],
      serverPlugins: [authEntry, customEntry],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: {
        resolveRoutePluginIds: () => ["mcp", "auth", "test-custom-none-mutator"],
        eventSubscribers: {},
        cronPluginIds: [],
        queuePluginIds: [],
      },
    } as never);

    const sqlite = new Database(":memory:");
    const { db, getBatchReads } = createFullD1(sqlite);
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../../../db/migrations/0000_kernel.sql"), "utf8"),
    );
    // Ensure plugin_tables / site_settings have mcp + custom plugin enabled
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('modules.states', ?, 1, ?)",
      )
      .run(
        JSON.stringify({ mcp: true, auth: true, "test-custom-none-mutator": true }),
        new Date().toISOString(),
      );

    const adminPat = "rin_pat_admin_invalidation_test";
    const userPat1 = "rin_pat_user_single_revoke";
    const userPat2 = "rin_pat_user_batch_revoke";
    const userPat3 = "rin_pat_user_disable_delete";
    const userPat4 = "rin_pat_user_custom_route";

    sqlite
      .prepare(
        "INSERT INTO users (id, username, display_name, role, status) VALUES (1, 'admin', 'Admin', 'admin', 'active')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO users (id, username, display_name, role, status) VALUES (2, 'bob', 'Bob', 'member', 'active')",
      )
      .run();

    sqlite
      .prepare(
        "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix) VALUES (1, 1, 'admin', ?, 'rin_pat_')",
      )
      .run(await sha256(adminPat));
    sqlite
      .prepare(
        "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix) VALUES (2, 2, 'p1', ?, 'rin_pat_')",
      )
      .run(await sha256(userPat1));
    sqlite
      .prepare(
        "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix) VALUES (3, 2, 'p2', ?, 'rin_pat_')",
      )
      .run(await sha256(userPat2));
    sqlite
      .prepare(
        "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix) VALUES (4, 2, 'p3', ?, 'rin_pat_')",
      )
      .run(await sha256(userPat3));
    sqlite
      .prepare(
        "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix) VALUES (5, 2, 'p4', ?, 'rin_pat_')",
      )
      .run(await sha256(userPat4));

    const env = { DB: db } as unknown as RinEnv;
    const mcpPing = (tok: string) =>
      handleMcpFastRequest(
        new Request("https://example.test/api/mcp", {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
        env,
      );

    // 1. Single PAT revocation via DELETE /api/v1/tokens/2
    expect((await mcpPing(userPat1)).status).toBe(200);
    const readsBefore1 = getBatchReads();
    expect((await mcpPing(userPat1)).status).toBe(200);
    expect(getBatchReads()).toBe(readsBefore1); // confirmed cached

    const delTokenRes = await handleApiRequest(
      new Request("https://example.test/api/v1/tokens/2", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(delTokenRes.status).toBe(200);
    expect((await mcpPing(userPat1)).status).toBe(401);

    // 2. Batch PAT revocation via POST /api/v1/tokens/batch
    expect((await mcpPing(userPat2)).status).toBe(200);
    const batchDelRes = await handleApiRequest(
      new Request("https://example.test/api/v1/tokens/batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminPat}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", ids: [3] }),
      }),
      env,
    );
    expect(batchDelRes.status).toBe(200);
    expect((await mcpPing(userPat2)).status).toBe(401);

    // 3. Disable user via PATCH /api/v1/users/2
    expect((await mcpPing(userPat3)).status).toBe(200);
    const disableRes = await handleApiRequest(
      new Request("https://example.test/api/v1/users/2", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${adminPat}`, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "disabled" }),
      }),
      env,
    );
    expect(disableRes.status).toBe(200);
    expect((await mcpPing(userPat3)).status).toBe(401);

    // Re-enable user, re-warm cache, test role change invalidation, then delete user via DELETE /api/v1/users/2
    const enableRes = await handleApiRequest(
      new Request("https://example.test/api/v1/users/2", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${adminPat}`, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "active" }),
      }),
      env,
    );
    expect(enableRes.status).toBe(200);
    expect((await mcpPing(userPat3)).status).toBe(200);
    const readsBeforeRoleChange = getBatchReads();
    expect((await mcpPing(userPat3)).status).toBe(200);
    expect(getBatchReads()).toBe(readsBeforeRoleChange); // cached before role change

    const roleRes = await handleApiRequest(
      new Request("https://example.test/api/v1/users/2", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${adminPat}`, "Content-Type": "application/json" },
        body: JSON.stringify({ role: "author" }),
      }),
      env,
    );
    expect(roleRes.status).toBe(200);
    const readsAfterRoleChange = getBatchReads();
    expect((await mcpPing(userPat3)).status).toBe(200);
    expect(getBatchReads()).toBe(readsAfterRoleChange + 1); // invalidated, re-queried DB

    // Also test custom cacheScope="none" route that doesn't call invalidateAuthCache directly
    expect((await mcpPing(userPat4)).status).toBe(200);
    const customRevokeRes = await handleApiRequest(
      new Request("https://example.test/api/v1/custom-revoke/5", {
        method: "POST",
      }),
      env,
    );
    expect(customRevokeRes.status).toBe(200);
    expect((await mcpPing(userPat4)).status).toBe(401);

    // Delete user via DELETE /api/v1/users/2
    expect((await mcpPing(userPat3)).status).toBe(200);
    const deleteUserRes = await handleApiRequest(
      new Request("https://example.test/api/v1/users/2", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(deleteUserRes.status).toBe(200);
    expect((await mcpPing(userPat3)).status).toBe(401);

    // Creating a new PAT via POST /api/v1/tokens also bumps auth cache epoch while preserving cacheScope=none
    const epochBeforeCreate = getAuthCacheEpoch(db);
    const createTokenRes = await handleApiRequest(
      new Request("https://example.test/api/v1/tokens", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminPat}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "newly-created-pat" }),
      }),
      env,
    );
    expect(createTokenRes.status).toBe(201);
    expect(getAuthCacheEpoch(db)).toBeGreaterThan(epochBeforeCreate);
    const createdPayload = (await createTokenRes.json()) as { token: string };
    expect((await mcpPing(createdPayload.token)).status).toBe(200);
  });

  test("mcp-fast rejects oversized JSON-RPC batch arrays (> 20) with HTTP 400 and code -32600", async () => {
    const oversized = Array.from({ length: 21 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "ping",
    }));
    const res = await handleMcpFastRequest(
      new Request("https://example.test/mcp", {
        method: "POST",
        headers: { Authorization: "Bearer rin_pat_test_batch", "Content-Type": "application/json" },
        body: JSON.stringify(oversized),
      }),
      { DB: {} as D1Database } as RinEnv,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32600);
  });

  test("mcp-fast rejects oversized request bodies with HTTP 413 (Content-Length and streamed)", async () => {
    const env = { DB: {} as D1Database } as RinEnv;
    const authHeaders: Record<string, string>[] = [
      { Authorization: "Bearer rin_pat_oversize_test" },
      { Authorization: "Bearer oauth_token_oversize" },
      { Cookie: "rin_session=abc123" },
    ];

    for (const extraHeader of authHeaders) {
      // 1) Declared Content-Length exceeding MAX_MCP_REQUEST_BYTES
      const declaredRes = await handleMcpFastRequest(
        new Request("https://example.test/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": String(MAX_MCP_REQUEST_BYTES + 1),
            ...extraHeader,
          },
          body: "{}",
        }),
        env,
      );
      expect(declaredRes.status).toBe(413);
      const declaredBody = (await declaredRes.json()) as { error: { code: number } };
      expect(declaredBody.error.code).toBe(-32600);

      // 2) Streamed body exceeding MAX_MCP_REQUEST_BYTES without Content-Length header
      let canceled = false;
      let sent = 0;
      const chunk = new Uint8Array(256 * 1024);
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent > MAX_MCP_REQUEST_BYTES + chunk.byteLength) {
            controller.close();
            return;
          }
          sent += chunk.byteLength;
          controller.enqueue(chunk);
        },
        cancel() {
          canceled = true;
        },
      });
      const streamRes = await handleMcpFastRequest(
        new Request("https://example.test/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...extraHeader },
          body: stream,
        }),
        env,
      );
      expect(streamRes.status).toBe(413);
      expect(canceled).toBe(true);
    }
  });
});
