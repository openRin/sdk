import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FeatureManifest } from "@openrin/contracts";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import { ADMIN_ONLY_MODULE_IDS, isModuleAdminOnly } from "../routes/admin-system.ts";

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
    expect(enableMcp.headers.get("X-Rin-Cache-Scope")).toBe("none");

    // Another admin-only module toggle -> none
    const enableMailbox = await patchModules({ mailbox: true });
    expect(enableMailbox.status).toBe(200);
    expect(enableMailbox.headers.get("X-Rin-Cache-Scope")).toBe("none");

    // No-op toggle on public module already at default state -> none
    const noopComments = await patchModules({ comments: true });
    expect(noopComments.status).toBe(200);
    expect(noopComments.headers.get("X-Rin-Cache-Scope")).toBe("none");

    // Public-affecting module toggle -> full
    const enableMoments = await patchModules({ moments: true });
    expect(enableMoments.status).toBe(200);
    expect(enableMoments.headers.get("X-Rin-Cache-Scope")).toBe("full");

    // Disabling public-affecting module alongside admin-only toggle -> full
    const mixedToggle = await patchModules({ mcp: false, comments: false });
    expect(mixedToggle.status).toBe(200);
    expect(mixedToggle.headers.get("X-Rin-Cache-Scope")).toBe("full");
    expect(ADMIN_ONLY_MODULE_IDS.has("analytics-insights")).toBe(false);
  });

  test("manifest affectsPublicSite strictly overrides legacy ADMIN_ONLY_MODULE_IDS fallback", async () => {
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
    expect(isModuleAdminOnly("mcp")).toBe(true);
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
    expect(customRes.headers.get("X-Rin-Cache-Scope")).toBe("none");

    const overrideRes = await patchModules({ mcp: true });
    expect(overrideRes.status).toBe(200);
    expect(overrideRes.headers.get("X-Rin-Cache-Scope")).toBe("full");
  });

  test("POST /migrations/apply, PUT /plugins/:id/config, and DELETE /plugins/:id/data emit accurate X-Rin-Cache-Scope", async () => {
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
    expect(migRes.headers.get("X-Rin-Cache-Scope")).toBe("none");

    const adminCfgRes = await api.fetch(
      new Request("https://example.test/v1/admin/plugins/admin-tool/config", {
        method: "PUT",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ config: { flag: true } }),
      }),
      env,
    );
    expect(adminCfgRes.status).toBe(200);
    expect(adminCfgRes.headers.get("X-Rin-Cache-Scope")).toBe("none");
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
    expect(publicCfgRes.headers.get("X-Rin-Cache-Scope")).toBe("full");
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
    expect(purgeRes.headers.get("X-Rin-Cache-Scope")).toBe("none");
  });
});
