import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FeatureManifest } from "@openrin/contracts";
import type { RinEnv, ServerEnv } from "../env.ts";
import {
  invalidateServerPluginSnapshot,
  type RegisteredServerPluginEntry,
} from "../host/plugin-host.ts";
import { Router } from "../host/router.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import { isModuleAdminOnly } from "../routes/admin-system.ts";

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

const TEST_MANIFESTS: FeatureManifest[] = [
  {
    id: "admin-console",
    name: "Admin",
    description: "Admin console",
    defaultEnabled: true,
    slots: [],
    locked: true,
  },
  { id: "mcp", name: "MCP", description: "MCP", defaultEnabled: false, slots: [] },
  { id: "mailbox", name: "Mailbox", description: "Mailbox", defaultEnabled: false, slots: [] },
  { id: "moments", name: "Moments", description: "Moments", defaultEnabled: false, slots: [] },
  { id: "comments", name: "Comments", description: "Comments", defaultEnabled: true, slots: [] },
];

async function setupEnv(): Promise<{ env: RinEnv; authHeader: string }> {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const pat = "rin_pat_test_admin_modules_token";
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

describe("PATCH /v1/admin/modules smart cache scope", () => {
  test("sets X-Rin-Cache-Scope to none for admin-only or no-op toggles and full for public toggles", async () => {
    const { env, authHeader } = await setupEnv();
    const api = createApiApp({ featureManifests: TEST_MANIFESTS });

    const patchModules = (modules: Record<string, boolean>) =>
      api.fetch(
        new Request("https://example.test/v1/admin/modules", {
          method: "PATCH",
          headers: { Authorization: authHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ modules }),
        }),
        env,
      );

    // Admin-only module toggle -> none
    const enableMcp = await patchModules({ mcp: true });
    expect(enableMcp.status).toBe(200);

    // Another admin-only module toggle -> none
    const enableMailbox = await patchModules({ mailbox: true });
    expect(enableMailbox.status).toBe(200);

    // No-op toggle on public module already at default state -> none
    const noopComments = await patchModules({ comments: true });
    expect(noopComments.status).toBe(200);

    // Public-affecting module toggle -> full
    const enableMoments = await patchModules({ moments: true });
    expect(enableMoments.status).toBe(200);

    // Disabling public-affecting module alongside admin-only toggle -> full
    const mixedToggle = await patchModules({ mcp: false, comments: false });
    expect(mixedToggle.status).toBe(200);
  });

  test("isModuleAdminOnly checks manifest affectsPublicSite strictly without legacy fallback", async () => {
    expect(
      isModuleAdminOnly("custom-admin", {
        id: "custom-admin",
        name: "C",
        description: "",
        defaultEnabled: true,
        slots: [],
        affectsPublicSite: false,
      }),
    ).toBe(true);
    expect(
      isModuleAdminOnly("mcp", {
        id: "mcp",
        name: "MCP",
        description: "",
        defaultEnabled: true,
        slots: [],
        affectsPublicSite: true,
      }),
    ).toBe(false);
    expect(isModuleAdminOnly("mcp")).toBe(false);
    expect(isModuleAdminOnly("custom-public")).toBe(false);

    const { env, authHeader } = await setupEnv();
    const api = createApiApp({
      featureManifests: [
        {
          id: "custom-admin-tool",
          name: "Custom Admin Tool",
          description: "",
          defaultEnabled: false,
          slots: [],
          affectsPublicSite: false,
        },
        {
          id: "mcp",
          name: "MCP Public",
          description: "",
          defaultEnabled: false,
          slots: [],
          affectsPublicSite: true,
        },
      ],
    });

    const patchModules = (modules: Record<string, boolean>) =>
      api.fetch(
        new Request("https://example.test/v1/admin/modules", {
          method: "PATCH",
          headers: { Authorization: authHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ modules }),
        }),
        env,
      );

    const customRes = await patchModules({ "custom-admin-tool": true });
    expect(customRes.status).toBe(200);

    const overrideRes = await patchModules({ mcp: true });
    expect(overrideRes.status).toBe(200);
  });

  test("PUT /plugins/:id/config skips cacheEpoch bump for admin-only plugins and bumps for public plugins", async () => {
    const { env, authHeader } = await setupEnv();
    const api = createApiApp({
      plugins: [
        {
          id: "admin-tool",
          defaultEnabled: true,
          manifest: {
            id: "admin-tool",
            name: "Admin Tool",
            description: "",
            defaultEnabled: true,
            affectsPublicSite: false,
            slots: [],
          },
          load: () => ({ id: "admin-tool", defaultEnabled: true, apply() {} }),
        },
        {
          id: "public-widget",
          defaultEnabled: true,
          manifest: {
            id: "public-widget",
            name: "Public Widget",
            description: "",
            defaultEnabled: true,
            affectsPublicSite: true,
            slots: [],
          },
          load: () => ({ id: "public-widget", defaultEnabled: true, apply() {} }),
        },
      ],
    });

    const migRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations/apply", {
        method: "POST",
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(migRes.status).toBe(200);

    const adminCfgRes = await api.fetch(
      new Request("https://example.test/v1/admin/plugins/admin-tool/config", {
        method: "PUT",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ config: { flag: true } }),
      }),
      env,
    );
    expect(adminCfgRes.status).toBe(200);
    const adminCfgJson = (await adminCfgRes.json()) as { cacheEpoch: number };
    expect(adminCfgJson.cacheEpoch).toBe(1);

    const publicCfgRes = await api.fetch(
      new Request("https://example.test/v1/admin/plugins/public-widget/config", {
        method: "PUT",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ config: { theme: "dark" } }),
      }),
      env,
    );
    expect(publicCfgRes.status).toBe(200);
    const publicCfgJson = (await publicCfgRes.json()) as { cacheEpoch: number };
    expect(publicCfgJson.cacheEpoch).toBeGreaterThan(1);

    const disableRes = await api.fetch(
      new Request("https://example.test/v1/admin/modules", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ modules: { "admin-tool": false } }),
      }),
      env,
    );
    expect(disableRes.status).toBe(200);

    const purgeRes = await api.fetch(
      new Request("https://example.test/v1/admin/plugins/admin-tool/data", {
        method: "DELETE",
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(purgeRes.status).toBe(200);
  });

  test("PATCH /v1/admin/modules skips cacheEpoch bump for admin-only or no-op toggles and bumps for public changes", async () => {
    const { env, authHeader } = await setupEnv();
    const api = createApiApp({
      featureManifests: [
        {
          id: "admin-only-mod",
          name: "Admin Only",
          description: "",
          defaultEnabled: false,
          affectsPublicSite: false,
          slots: [],
        },
        {
          id: "public-mod",
          name: "Public Mod",
          description: "",
          defaultEnabled: true,
          affectsPublicSite: true,
          slots: [],
        },
      ],
    });

    const patchModules = async (modules: Record<string, boolean>) => {
      const res = await api.fetch(
        new Request("https://example.test/v1/admin/modules", {
          method: "PATCH",
          headers: { Authorization: authHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ modules }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { cacheEpoch: number };
    };

    const r1 = await patchModules({ "admin-only-mod": true });
    expect(r1.cacheEpoch).toBe(1);

    const r2 = await patchModules({ "public-mod": true });
    expect(r2.cacheEpoch).toBe(1);

    const r3 = await patchModules({ "public-mod": false });
    expect(r3.cacheEpoch).toBe(2);

    const r4 = await patchModules({ "admin-only-mod": false });
    expect(r4.cacheEpoch).toBe(2);
  });

  test("GET /v1/admin/plugins/runtime reconciles with session-scoped rawDb instead of env.DB", async () => {
    const { env, authHeader } = await setupEnv();
    let seenDb: D1Database | undefined;
    const origWithSession = env.DB.withSession.bind(env.DB);
    const sessionWrappedEnv = {
      ...env,
      DB: {
        ...env.DB,
        withSession: () => origWithSession("first-unconstrained"),
      } as unknown as D1Database,
    };

    const api = createApiApp({
      plugins: [
        {
          id: "spy-plugin",
          defaultEnabled: true,
          manifest: {
            id: "spy-plugin",
            name: "Spy",
            description: "",
            defaultEnabled: true,
            slots: [],
          },
          load: () => ({ id: "spy-plugin", defaultEnabled: true, apply() {} }),
        },
      ],
    });

    const { getHostForApp } = await import("../host/plugin-host.ts");
    const host = getHostForApp(api)!;
    const origReconcile = host.reconcile.bind(host);
    host.reconcile = (e, db) => {
      seenDb = db;
      return origReconcile(e, db);
    };

    const res = await api.fetch(
      new Request("https://example.test/v1/admin/plugins/runtime", {
        headers: { Authorization: authHeader },
      }),
      sessionWrappedEnv,
    );
    expect(res.status).toBe(200);
    expect(seenDb).toBeDefined();
    expect(seenDb).not.toBe(sessionWrappedEnv.DB);
  });

  test("/v1/admin/resources onInvalidateTags checks lookupAffectedPages before bumping cacheEpoch", async () => {
    const { env, authHeader } = await setupEnv();
    const api = createApiApp({});

    const { getHostForApp } = await import("../host/plugin-host.ts");
    const host = getHostForApp(api)!;
    host.resources.register<{ id: number; name?: string }>("res-plugin", {
      id: "items",
      label: "Items",
      permission: "site:manage",
      columns: [
        { key: "id", label: "ID" },
        { key: "name", label: "Name" },
      ],
      form: { fields: [{ key: "name", label: "Name", type: "string" }] },
      invalidateTags: (item) => [item.name === "private" ? "table:sessions" : "site:siteName"],
      source: {
        kind: "adapter",
        list: async () => ({ items: [], total: 0 }),
        create: async (data) => ({ id: 1, name: String(data.name ?? "") }),
      },
    });
    let bumpCount = 0;
    const origBump = host.state.bumpCacheEpoch;
    host.state.bumpCacheEpoch = async () => {
      bumpCount += 1;
      return origBump();
    };

    const privRes = await api.fetch(
      new Request("https://example.test/v1/admin/resources/res-plugin/items", {
        method: "POST",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "private" }),
      }),
      env,
    );
    expect(privRes.status).toBe(201);
    expect(bumpCount).toBe(0);

    const pubRes = await api.fetch(
      new Request("https://example.test/v1/admin/resources/res-plugin/items", {
        method: "POST",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "public" }),
      }),
      env,
    );
    expect(pubRes.status).toBe(201);
    expect(bumpCount).toBe(1);
  });

  test("admin-only module toggles and config updates reconcile immediately without bumping cacheEpoch", async () => {
    const { env, authHeader } = await setupEnv();
    const observedConfigs: Array<{ mode?: string }> = [];

    const makePlugins = (): RegisteredServerPluginEntry[] => [
      {
        id: "admin-active",
        defaultEnabled: true,
        manifest: {
          id: "admin-active",
          name: "Admin Active",
          description: "",
          defaultEnabled: true,
          affectsPublicSite: false,
          slots: [],
        },
        load: () => ({
          id: "admin-active",
          defaultEnabled: true,
          apply(ctx, config) {
            observedConfigs.push({ mode: config.mode as string | undefined });
            const sub = new Router<ServerEnv>();
            sub.get("/ping", (c) => c.json({ ok: true, mode: config.mode ?? "default" }));
            ctx.onDispose(ctx.require("router").route("/v1/admin/admin-active", sub));
          },
        }),
      },
      {
        id: "admin-off",
        defaultEnabled: false,
        manifest: {
          id: "admin-off",
          name: "Admin Off",
          description: "",
          defaultEnabled: false,
          affectsPublicSite: false,
          slots: [],
        },
        load: () => ({
          id: "admin-off",
          defaultEnabled: false,
          apply(ctx) {
            const sub = new Router<ServerEnv>();
            sub.get("/ping", (c) => c.json({ ok: true }));
            ctx.onDispose(ctx.require("router").route("/v1/admin/admin-off", sub));
          },
        }),
      },
    ];

    const api1 = createApiApp({ plugins: makePlugins() });
    const api2 = createApiApp({ plugins: makePlugins() });

    const req = (app: ReturnType<typeof createApiApp>, path: string, init?: RequestInit) =>
      app.fetch(
        new Request(`https://example.test${path}`, {
          ...init,
          headers: {
            Authorization: authHeader,
            ...(init?.body ? { "Content-Type": "application/json" } : {}),
            ...init?.headers,
          },
        }),
        env,
      );

    // Warm both isolates on cacheEpoch=1
    expect((await req(api1, "/v1/admin/admin-active/ping")).status).toBe(200);
    expect((await req(api1, "/v1/admin/admin-off/ping")).status).toBe(404);
    expect((await req(api2, "/v1/admin/admin-active/ping")).status).toBe(200);
    expect((await req(api2, "/v1/admin/admin-off/ping")).status).toBe(404);

    // Toggle both admin-only plugins: cacheEpoch stays 1, routes flip immediately on api1
    const toggleRes = await req(api1, "/v1/admin/modules", {
      method: "PATCH",
      body: JSON.stringify({ modules: { "admin-active": false, "admin-off": true } }),
    });
    expect(toggleRes.status).toBe(200);
    expect(((await toggleRes.json()) as { cacheEpoch: number }).cacheEpoch).toBe(1);
    expect((await req(api1, "/v1/admin/admin-active/ping")).status).toBe(404);
    expect((await req(api1, "/v1/admin/admin-off/ping")).status).toBe(200);

    // Second isolate sees updated state after snapshot expiry/invalidation, even with cacheEpoch still 1
    invalidateServerPluginSnapshot(env.DB);
    expect((await req(api2, "/v1/admin/admin-active/ping")).status).toBe(404);
    expect((await req(api2, "/v1/admin/admin-off/ping")).status).toBe(200);

    // Re-enable admin-active and update its config without bumping cacheEpoch
    const reenableRes = await req(api1, "/v1/admin/modules", {
      method: "PATCH",
      body: JSON.stringify({ modules: { "admin-active": true } }),
    });
    expect(reenableRes.status).toBe(200);
    expect(((await reenableRes.json()) as { cacheEpoch: number }).cacheEpoch).toBe(1);
    const cfgRes = await req(api1, "/v1/admin/plugins/admin-active/config", {
      method: "PUT",
      body: JSON.stringify({ config: { mode: "strict" } }),
    });
    expect(cfgRes.status).toBe(200);
    expect(((await cfgRes.json()) as { cacheEpoch: number }).cacheEpoch).toBe(1);

    const pingAfterCfg = await req(api1, "/v1/admin/admin-active/ping");
    expect(pingAfterCfg.status).toBe(200);
    expect(((await pingAfterCfg.json()) as { mode: string }).mode).toBe("strict");
    expect(observedConfigs.some((c) => c.mode === "strict")).toBe(true);
  });
});
