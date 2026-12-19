import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import type { RinEnv } from "@openrin/server";
import {
  handleMcpFastRequest,
  invalidateMcpFastAuthCache,
  shouldTouchPat,
} from "../../handlers/mcp-fast.ts";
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
});
