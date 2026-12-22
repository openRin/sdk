import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { handleApiRequest } from "../../handlers/api.ts";
import { createMcpFastHandler, invalidateMcpFastAuthCache } from "../../handlers/mcp-fast.ts";
import { setWorkerAppConfig } from "../../runtime-config.ts";
import { buildWorkerRoutes } from "../../worker-routes.ts";

describe("web-host generic route and provenance-driven invalidation contracts", () => {
  afterEach(() => {
    invalidateMcpFastAuthCache();
  });

  test("buildWorkerRoutes places fastRoutes before api and extraRoutes before ssr", () => {
    const fast = { name: "custom-fast", match: () => false, handle: () => new Response("fast") };
    const extra = { name: "custom-extra", match: () => false, handle: () => new Response("extra") };
    const routes = buildWorkerRoutes([extra], [fast]);
    const names = routes.map((r) => r.name);
    expect(names.indexOf("custom-fast")).toBeLessThan(names.indexOf("api"));
    expect(names.indexOf("custom-extra")).toBeLessThan(names.indexOf("ssr"));
    expect(names.indexOf("custom-extra")).toBeGreaterThan(names.indexOf("api"));
  });

  test("handleApiRequest triggers onAfterApiMutation only when D1 writes mutate public tags", async () => {
    let afterMutationCalls = 0;
    const sqlite = new Database(":memory:");
    const mockDb = {
      prepare: () => ({
        bind: () => ({
          all: async () => ({ results: [] }),
          first: async () => null,
          run: async () => ({}),
        }),
        all: async () => ({ results: [] }),
        first: async () => null,
        run: async () => ({}),
      }),
      withSession: () => mockDb,
    } as unknown as D1Database;

    const plugin = defineServerPlugin({
      id: "hook-test",
      defaultEnabled: true,
      apply(ctx) {
        const router = ctx.require("router");
        router.lazy("/v1/custom-rpc", async () => {
          const { Router } = await import("@openrin/server");
          const sub = new Router();
          sub.post("/query", (c) => c.json({ ok: true }));
          sub.post("/mutate", async (c) => {
            await c.get("db").prepare("INSERT INTO moments (content) VALUES (?)").bind("hi").run();
            return c.json({ ok: true });
          });
          return sub as never;
        });
      },
    });

    setWorkerAppConfig({
      themes: [],
      serverPlugins: [
        {
          id: "hook-test",
          defaultEnabled: true,
          locked: true,
          manifest: {
            id: "hook-test",
            name: "Hook",
            description: "",
            defaultEnabled: true,
            locked: true,
            slots: [],
          },
          load: () => plugin,
        },
      ],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: ["hook-test"],
      aotDispatch: {
        resolveRoutePluginIds: () => ["hook-test"],
        eventSubscribers: {},
        cronPluginIds: [],
        queuePluginIds: [],
      },
      hooks: {
        onAfterApiMutation: async (ctx) => {
          afterMutationCalls += 1;
          return ctx.response;
        },
      },
    });

    const queryRes = await handleApiRequest(
      new Request("https://example.test/api/v1/custom-rpc/query", { method: "POST" }),
      { DB: mockDb } as unknown as RinEnv,
    );
    expect(queryRes.status).toBe(200);
    expect(afterMutationCalls).toBe(0);

    const mutateRes = await handleApiRequest(
      new Request("https://example.test/api/v1/custom-rpc/mutate", { method: "POST" }),
      { DB: mockDb } as unknown as RinEnv,
    );
    expect(mutateRes.status).toBe(200);
    expect(afterMutationCalls).toBe(1);

    // Post-mutation D1 lookup failure must not turn a committed 200 write into a 500
    const origError = console.error;
    console.error = () => {};
    try {
      const failingLookupDb = {
        prepare: (sql: string) => {
          if (sql.includes("page_input_deps")) {
            return {
              bind: function () {
                return this;
              },
              all: async () => {
                throw new Error("D1_ERROR: daily row write limit exceeded");
              },
              first: async () => {
                throw new Error("D1_ERROR: daily row write limit exceeded");
              },
            };
          }
          return mockDb.prepare(sql);
        },
        batch: (stmts: D1PreparedStatement[]) => mockDb.batch(stmts),
        withSession: () => failingLookupDb,
      } as unknown as D1Database;
      const resilientRes = await handleApiRequest(
        new Request("https://example.test/api/v1/custom-rpc/mutate", { method: "POST" }),
        { DB: failingLookupDb } as unknown as RinEnv,
      );
      expect(resilientRes.status).toBe(200);
    } finally {
      console.error = origError;
    }
    sqlite.close();
  });

  test("createMcpFastHandler supports custom pluginId and routePath", async () => {
    const token = "rin_pat_custom_mcp_fast_token";
    const hash = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
    ).toString("hex");
    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, status TEXT);
      CREATE TABLE api_tokens (id INTEGER PRIMARY KEY, user_id INTEGER, token_hash TEXT, expires_at TEXT, last_used_at TEXT);
      CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT);
    `);
    sqlite.prepare("INSERT INTO users VALUES (1, 'admin', 'active')").run();
    sqlite.prepare("INSERT INTO api_tokens VALUES (1, 1, ?, NULL, NULL)").run(hash);
    sqlite
      .prepare("INSERT INTO site_settings VALUES ('modules.states', ?)")
      .run(JSON.stringify({ "custom-mcp": false }));

    const wrap = (sql: string, params: unknown[] = []) => ({
      bind: (...next: unknown[]) => wrap(sql, next),
      all: async () => ({
        success: true,
        results: sqlite.query(sql).all(...(params as [])),
        meta: {},
      }),
      run: async () => {
        sqlite.query(sql).run(...(params as []));
        return { success: true, results: [], meta: {} };
      },
    });
    const db = {
      prepare: (sql: string) => wrap(sql),
      batch: async (stmts: D1PreparedStatement[]) => Promise.all(stmts.map((s) => s.all())),
      withSession: () => db,
    } as unknown as D1Database;

    let resolvedPath = "";
    setWorkerAppConfig({
      aotDispatch: {
        resolveRoutePluginIds: (path: string) => {
          resolvedPath = path;
          return path === "/custom-mcp" ? ["custom-mcp"] : [];
        },
        eventSubscribers: {},
        cronPluginIds: [],
        queuePluginIds: [],
      },
    } as never);

    const handler = createMcpFastHandler({ pluginId: "custom-mcp", routePath: "/custom-mcp" });
    const makeReq = () =>
      new Request("https://example.test/api/custom-mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });

    const disabledRes = await handler(makeReq(), { DB: db } as unknown as RinEnv);
    expect(resolvedPath).toBe("/custom-mcp");
    expect(disabledRes.status).toBe(404);

    const forcedRes = await handler(makeReq(), {
      DB: db,
      RIN_FORCE_PLUGINS: "custom-mcp",
    } as unknown as RinEnv);
    expect(forcedRes.status).toBe(200);
    sqlite.close();
  });
});
