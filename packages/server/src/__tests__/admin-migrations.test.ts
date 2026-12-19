import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  ApplyMigrationsResponseDTO,
  MigrationStatusDTO,
  PluginRuntimeInfoDTO,
} from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { RinEnv } from "../env.ts";
import {
  createApiApp,
  extractMigrationPluginId,
  filterEnabledPluginMigrations,
  invalidateServerPluginSnapshot,
  type RegisteredServerPluginEntry,
} from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";

function createTestD1(sqlite: Database, log?: string[]): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() => {
        log?.push(`FIRST ${query}`);
        return (
          (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null
        );
      },
      run: async () => {
        log?.push(`RUN ${query}`);
        sqlite.prepare(query).run(...(bound as SQLQueryBindings[]));
        return { success: true, results: [], meta: {} };
      },
      all: async <T = unknown>() => {
        log?.push(`ALL ${query}`);
        return {
          success: true,
          results: sqlite.prepare(query).all(...(bound as SQLQueryBindings[])) as T[],
          meta: {},
        };
      },
      raw: async () => [],
    }) as unknown as D1PreparedStatement;

  return {
    prepare: (query: string) => wrapStmt(query),
    dump: async () => new ArrayBuffer(0),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      const start = log?.length ?? 0;
      const results = await Promise.all(stmts.map((s) => s.all<T>()));
      if (log) {
        const inner = log.splice(start);
        log.push(`BATCH [${inner.join(" | ")}]`);
      }
      return results;
    },
    exec: async (query: string) => {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
    withSession: () => createTestD1(sqlite, log),
  } as unknown as D1Database;
}

function listTableNames(sqlite: Database): string[] {
  const rows = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
    .all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

const TEST_PLUGINS: readonly RegisteredServerPluginEntry[] = [
  {
    id: "comments",
    defaultEnabled: true,
    manifest: {
      id: "comments",
      name: "Comments",
      description: "Article comments",
      defaultEnabled: true,
      locked: false,
      slots: [],
    },
    load: () => ({ id: "comments", name: "Comments", apply: () => {} }),
    migrations: [
      {
        name: "0001_init_comments.sql",
        sql: "CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);",
        ownedTables: ["comments"],
      },
    ],
  },
  {
    id: "optional-mod",
    defaultEnabled: false,
    manifest: {
      id: "optional-mod",
      name: "Optional Module",
      description: "Disabled by default",
      defaultEnabled: false,
      locked: false,
      slots: [],
    },
    load: () => ({ id: "optional-mod", name: "Optional Module", apply: () => {} }),
    migrations: [
      {
        name: "0001_init_optional.sql",
        sql: "CREATE TABLE IF NOT EXISTS optional_items (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL);",
        ownedTables: ["optional_items"],
      },
    ],
  },
];

async function setupTestEnv(
  options: {
    applyAllCoreMigrations?: boolean;
    moduleOverrides?: Record<string, boolean>;
    appliedMigrations?: string[];
    forcePlugins?: string;
    queryLog?: string[];
  } = {},
): Promise<{ sqlite: Database; env: RinEnv; authHeader: string }> {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);",
  );

  if (options.applyAllCoreMigrations !== false) {
    for (const mig of BUNDLED_MIGRATIONS) {
      if (mig.name !== "0000_kernel.sql") {
        sqlite.exec(mig.sql);
      }
      sqlite.prepare("INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)").run(mig.name);
    }
  } else {
    sqlite.prepare("INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)").run("0000_kernel.sql");
  }

  for (const name of options.appliedMigrations ?? []) {
    sqlite.prepare("INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)").run(name);
  }

  if (options.moduleOverrides) {
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
      )
      .run(
        SETTING_KEYS.MODULES_STATES,
        JSON.stringify(options.moduleOverrides),
        new Date().toISOString(),
      );
  }

  const pat = "rin_pat_test_admin_migrations";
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

  const env = {
    DB: createTestD1(sqlite, options.queryLog),
    ...(options.forcePlugins ? { RIN_FORCE_PLUGINS: options.forcePlugins } : {}),
  } as unknown as RinEnv;

  return { sqlite, env, authHeader: `Bearer ${pat}` };
}

describe("admin migrations filtering for disabled plugins", () => {
  test("extractMigrationPluginId and filterEnabledPluginMigrations always keep core migrations and filter plugin migrations", () => {
    expect(extractMigrationPluginId({ name: "0000_kernel.sql" })).toBeNull();
    expect(extractMigrationPluginId({ name: "plugin:comments:0001_init_comments.sql" })).toBe(
      "comments",
    );
    expect(
      extractMigrationPluginId({
        name: "custom_name.sql",
        pluginId: "comments",
      }),
    ).toBe("comments");

    const filtered = filterEnabledPluginMigrations(
      [
        { name: "0000_kernel.sql", sql: "SELECT 1;" },
        { name: "plugin:comments:0001_init_comments.sql", sql: "SELECT 1;", pluginId: "comments" },
        { name: "plugin:notes:0001_init_notes.sql", sql: "SELECT 1;" },
        { name: "plugin:search:0001_init_search.sql", sql: "SELECT 1;", pluginId: "search" },
      ],
      { comments: false, notes: true },
    );

    expect(filtered.map((m) => m.name)).toEqual([
      "0000_kernel.sql",
      "plugin:notes:0001_init_notes.sql",
    ]);
  });

  test("excludes disabled plugin migrations from pending list, runtime info, and apply", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv({
      moduleOverrides: { comments: false },
    });
    const api = createApiApp({ plugins: TEST_PLUGINS });

    const statusRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as MigrationStatusDTO;
    expect(status.pending).toEqual([]);
    expect(status.total).toBe(BUNDLED_MIGRATIONS.length);

    const runtimeRes = await api.fetch(
      new Request("https://example.test/v1/admin/plugins/runtime", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(runtimeRes.status).toBe(200);
    const runtimeBody = (await runtimeRes.json()) as { plugins: PluginRuntimeInfoDTO[] };
    const commentsInfo = runtimeBody.plugins.find((p) => p.id === "comments");
    const optionalInfo = runtimeBody.plugins.find((p) => p.id === "optional-mod");
    expect(commentsInfo?.enabled).toBe(false);
    expect(commentsInfo?.pendingMigrations).toEqual([]);
    expect(optionalInfo?.enabled).toBe(false);
    expect(optionalInfo?.pendingMigrations).toEqual([]);

    const applyRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations/apply", {
        method: "POST",
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(applyRes.status).toBe(200);
    const applyBody = (await applyRes.json()) as ApplyMigrationsResponseDTO;
    expect(applyBody.applied).toEqual([]);
    expect(applyBody.pending).toEqual([]);

    const tables = listTableNames(sqlite);
    expect(tables).not.toContain("comments");
    expect(tables).not.toContain("optional_items");
  });

  test("preserves previously applied migration of a disabled plugin in applied history without error", async () => {
    const { env, authHeader } = await setupTestEnv({
      moduleOverrides: { comments: false },
      appliedMigrations: ["plugin:comments:0001_init_comments.sql"],
    });
    const api = createApiApp({ plugins: TEST_PLUGINS });

    const statusRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as MigrationStatusDTO;
    expect(status.pending).toEqual([]);
    expect(status.applied).toContain("plugin:comments:0001_init_comments.sql");
  });

  test("re-enabling a plugin surfaces its unapplied migration in pending and applies it cleanly", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv({
      moduleOverrides: { comments: false },
    });
    const api = createApiApp({ plugins: TEST_PLUGINS });

    const disabledRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(((await disabledRes.json()) as MigrationStatusDTO).pending).toEqual([]);

    // Re-enable comments (leaving optional-mod disabled)
    sqlite
      .prepare("UPDATE site_settings SET value_json = ? WHERE key = ?")
      .run(JSON.stringify({ comments: true }), SETTING_KEYS.MODULES_STATES);
    invalidateServerPluginSnapshot(env.DB);

    const enabledRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(enabledRes.status).toBe(200);
    const enabledStatus = (await enabledRes.json()) as MigrationStatusDTO;
    expect(enabledStatus.pending).toEqual(["plugin:comments:0001_init_comments.sql"]);

    const runtimeRes = await api.fetch(
      new Request("https://example.test/v1/admin/plugins/runtime", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    const runtimeBody = (await runtimeRes.json()) as { plugins: PluginRuntimeInfoDTO[] };
    expect(runtimeBody.plugins.find((p) => p.id === "comments")?.pendingMigrations).toEqual([
      "plugin:comments:0001_init_comments.sql",
    ]);
    expect(runtimeBody.plugins.find((p) => p.id === "optional-mod")?.pendingMigrations).toEqual([]);

    const applyRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations/apply", {
        method: "POST",
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(applyRes.status).toBe(200);
    const applyBody = (await applyRes.json()) as ApplyMigrationsResponseDTO;
    expect(applyBody.applied).toEqual(["plugin:comments:0001_init_comments.sql"]);
    expect(applyBody.pending).toEqual([]);

    const tables = listTableNames(sqlite);
    expect(tables).toContain("comments");
    expect(tables).not.toContain("optional_items");

    const afterRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    const afterStatus = (await afterRes.json()) as MigrationStatusDTO;
    expect(afterStatus.pending).toEqual([]);
    expect(afterStatus.applied).toContain("plugin:comments:0001_init_comments.sql");
  });

  test("core migrations always appear in pending and apply even when all plugins are disabled", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv({
      applyAllCoreMigrations: false,
      moduleOverrides: { comments: false, "optional-mod": false },
    });
    const api = createApiApp({ plugins: TEST_PLUGINS });

    const expectedPendingCore = BUNDLED_MIGRATIONS.filter((m) => m.name !== "0000_kernel.sql").map(
      (m) => m.name,
    );
    expect(expectedPendingCore.length).toBeGreaterThan(0);

    const statusRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as MigrationStatusDTO;
    expect(status.pending).toEqual(expectedPendingCore);

    const applyRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations/apply", {
        method: "POST",
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(applyRes.status).toBe(200);
    const applyBody = (await applyRes.json()) as ApplyMigrationsResponseDTO;
    expect(applyBody.applied).toEqual(expectedPendingCore);
    expect(applyBody.pending).toEqual([]);

    const tables = listTableNames(sqlite);
    expect(tables).toContain("site_assets");
    expect(tables).not.toContain("comments");
    expect(tables).not.toContain("optional_items");
  });

  test("includes migrations for plugins force-enabled via RIN_FORCE_PLUGINS", async () => {
    const { env, authHeader } = await setupTestEnv({
      moduleOverrides: { comments: false, "optional-mod": false },
      forcePlugins: "optional-mod",
    });
    const api = createApiApp({ plugins: TEST_PLUGINS });

    const statusRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as MigrationStatusDTO;
    expect(status.pending).toEqual(["plugin:optional-mod:0001_init_optional.sql"]);
  });

  test("lazy loadMigrations is invoked only for enabled plugins and hydrates rich manifests", async () => {
    const { env, authHeader } = await setupTestEnv({
      moduleOverrides: { comments: true, "optional-mod": false },
    });
    let commentsLoads = 0;
    let optionalLoads = 0;
    const lazyPlugins: readonly RegisteredServerPluginEntry[] = [
      {
        id: "comments",
        defaultEnabled: true,
        manifest: {
          id: "comments",
          name: "comments",
          description: "",
          defaultEnabled: true,
          locked: false,
          slots: [],
        },
        load: () => ({ id: "comments", name: "Comments", apply: () => {} }),
        loadMigrations: async () => {
          commentsLoads++;
          return [
            {
              name: "0001_lazy_comments.sql",
              sql: "CREATE TABLE IF NOT EXISTS lazy_comments (id INTEGER PRIMARY KEY AUTOINCREMENT);",
              ownedTables: ["lazy_comments"],
            },
          ];
        },
      },
      {
        id: "optional-mod",
        defaultEnabled: false,
        manifest: {
          id: "optional-mod",
          name: "optional-mod",
          description: "",
          defaultEnabled: false,
          locked: false,
          slots: [],
        },
        load: () => ({ id: "optional-mod", name: "Optional", apply: () => {} }),
        loadMigrations: async () => {
          optionalLoads++;
          return [
            {
              name: "0001_lazy_optional.sql",
              sql: "CREATE TABLE IF NOT EXISTS lazy_optional (id INTEGER PRIMARY KEY AUTOINCREMENT);",
              ownedTables: ["lazy_optional"],
            },
          ];
        },
      },
    ];
    const api = createApiApp({
      plugins: lazyPlugins,
      featureManifests: [
        {
          id: "comments",
          name: "Comments Rich",
          description: "Rich localized description",
          defaultEnabled: true,
          locked: false,
          slots: [],
        },
      ],
    });

    const statusRes = await api.fetch(
      new Request("https://example.test/v1/admin/migrations", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as MigrationStatusDTO;
    expect(status.pending).toEqual(["plugin:comments:0001_lazy_comments.sql"]);
    expect(commentsLoads).toBe(1);
    expect(optionalLoads).toBe(0);

    const runtimeRes = await api.fetch(
      new Request("https://example.test/v1/admin/plugins/runtime", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(runtimeRes.status).toBe(200);
    const runtimeBody = (await runtimeRes.json()) as { plugins: PluginRuntimeInfoDTO[] };
    const commentsInfo = runtimeBody.plugins.find((p) => p.id === "comments");
    expect(commentsInfo?.name).toBe("Comments Rich");
    expect(commentsInfo?.description).toBe("Rich localized description");
    expect(commentsInfo?.pendingMigrations).toEqual(["plugin:comments:0001_lazy_comments.sql"]);
    expect(optionalLoads).toBe(0);
  });

  test("PATCH /v1/admin/modules skips migration and redundant snapshot D1 queries on disable and applies only newly enabled migrations", async () => {
    const queryLog: string[] = [];
    const { sqlite, env, authHeader } = await setupTestEnv({
      moduleOverrides: { comments: true, "optional-mod": false, "no-mig-mod": false },
      appliedMigrations: ["plugin:comments:0001_init_comments.sql"],
      queryLog,
    });
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      )
      .run(
        SETTING_KEYS.PLUGIN_CONFIGS,
        JSON.stringify({ comments: { pageSize: 25 } }),
        new Date().toISOString(),
      );

    let commentsLoads = 0;
    let optionalLoads = 0;
    let seenCommentsConfig: Record<string, unknown> | undefined;
    const togglePlugins: readonly RegisteredServerPluginEntry[] = [
      {
        ...TEST_PLUGINS[0]!,
        migrations: undefined,
        load: () => ({
          id: "comments",
          name: "Comments",
          apply: async (ctx) => {
            seenCommentsConfig = await ctx.service("settings")?.getPluginConfig("comments");
          },
        }),
        loadMigrations: async () => {
          commentsLoads++;
          return TEST_PLUGINS[0]!.migrations ?? [];
        },
      },
      {
        ...TEST_PLUGINS[1]!,
        migrations: undefined,
        loadMigrations: async () => {
          optionalLoads++;
          return TEST_PLUGINS[1]!.migrations ?? [];
        },
      },
      {
        id: "no-mig-mod",
        defaultEnabled: false,
        manifest: {
          id: "no-mig-mod",
          name: "No Migration Module",
          description: "Has no migrations",
          defaultEnabled: false,
          locked: false,
          slots: [],
        },
        load: () => ({ id: "no-mig-mod", name: "No Migration Module", apply: () => {} }),
      },
    ];
    const api = createApiApp({ plugins: togglePlugins });

    const patchModules = (modules: Record<string, boolean>) =>
      api.fetch(
        new Request("https://example.test/v1/admin/modules", {
          method: "PATCH",
          headers: { Authorization: authHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ modules }),
        }),
        env,
      );

    // Warm auth/reconcile once so we measure steady-state module toggles
    await api.fetch(
      new Request("https://example.test/v1/admin/migrations", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    commentsLoads = 0;
    optionalLoads = 0;

    // 1. Disabling a module performs 0 d1_migrations / plugin_tables / loadMigrations / redundant site_settings reads
    queryLog.length = 0;
    const disableRes = await patchModules({ comments: false });
    expect(disableRes.status).toBe(200);
    expect(commentsLoads).toBe(0);
    expect(optionalLoads).toBe(0);
    expect(queryLog.some((q) => /d1_migrations/i.test(q))).toBe(false);
    expect(queryLog.some((q) => /plugin_tables/i.test(q))).toBe(false);
    expect(queryLog.filter((q) => /SELECT.*site_settings/i.test(q))).toHaveLength(1);

    // 2. Enabling a migration-free module performs 0 d1_migrations / plugin_tables queries
    queryLog.length = 0;
    const enableNoMigRes = await patchModules({ "no-mig-mod": true });
    expect(enableNoMigRes.status).toBe(200);
    expect(commentsLoads).toBe(0);
    expect(optionalLoads).toBe(0);
    expect(queryLog.some((q) => /d1_migrations/i.test(q))).toBe(false);
    expect(queryLog.some((q) => /plugin_tables/i.test(q))).toBe(false);
    expect(queryLog.filter((q) => /SELECT.*site_settings/i.test(q))).toHaveLength(1);

    // 3. Enabling optional-mod applies only its migration and records ownedTables
    queryLog.length = 0;
    const enableOptionalRes = await patchModules({ "optional-mod": true });
    expect(enableOptionalRes.status).toBe(200);
    expect(commentsLoads).toBe(0);
    expect(optionalLoads).toBe(1);
    expect(listTableNames(sqlite)).toContain("optional_items");
    const ownedRows = sqlite
      .prepare("SELECT plugin_id, table_name FROM plugin_tables WHERE plugin_id = 'optional-mod'")
      .all() as Array<{ plugin_id: string; table_name: string }>;
    expect(ownedRows).toEqual([{ plugin_id: "optional-mod", table_name: "optional_items" }]);
    expect(queryLog.some((q) => /CREATE TABLE IF NOT EXISTS d1_migrations/i.test(q))).toBe(false);
    expect(queryLog.filter((q) => /SELECT.*site_settings/i.test(q))).toHaveLength(1);

    // 4. Re-enabling comments (already applied migration) performs only 1 SELECT on d1_migrations and 0 writes to plugin_tables
    queryLog.length = 0;
    const reenableCommentsRes = await patchModules({ comments: true });
    expect(reenableCommentsRes.status).toBe(200);
    expect(commentsLoads).toBe(1);
    expect(optionalLoads).toBe(1);
    expect(queryLog.filter((q) => /d1_migrations/i.test(q))).toEqual([
      "ALL SELECT name FROM d1_migrations ORDER BY id ASC",
    ]);
    expect(queryLog.some((q) => /plugin_tables/i.test(q))).toBe(false);
    expect(queryLog.filter((q) => /SELECT.*site_settings/i.test(q))).toHaveLength(1);
    expect(seenCommentsConfig).toEqual({ pageSize: 25 });
  });
});
