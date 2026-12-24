import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { ServerPluginHost } from "../host/plugin-host.ts";
import { Router } from "../host/router.ts";
import {
  createFieldTraceProxy,
  createWriteProvenanceTracker,
  deletePageInputDeps,
  isPublicFallbackTag,
  lookupAffectedPages,
  normalizePageInputDepTags,
  PAGE_INPUT_DEPS_R2_KEY,
  recordReadForStatement,
  recordSettingDiffTags,
  recordWriteForStatement,
  registerSettingProvenance,
  registerTableProvenance,
  replacePageInputDeps,
  resetProvenanceRegistry,
  syncPageInputDepsInR2,
  traceJsonSettingRead,
  wrapD1ForReadTrace,
  wrapD1ForWriteTrace,
} from "../infra/input-provenance.ts";

function registerSampleBlogRules(): void {
  registerTableProvenance({
    table: "entries",
    entityIdColumns: ["entry_id", "id"],
    entityTagPrefix: "entry",
    slugLookupRowIdColumns: ["entry_id", "id"],
    listTag: "entries:list",
    structuralColumns: ["slug", "status", "type", "listed", "published_at", "locale"],
    listVisibleColumns: [
      "slug",
      "status",
      "type",
      "listed",
      "published_at",
      "locale",
      "title",
      "summary",
      "pinned",
      "pinned_at",
      "cover_image",
      "cover_image_variants",
      "category_id",
      "password_hash",
      "sort_order",
    ],
    structural: true,
    structuralTag: "entries",
  });
  registerTableProvenance({
    table: "entry_translations",
    entityIdColumns: ["entry_id", "id"],
    entityTagPrefix: "entry",
    slugLookupRowIdColumns: ["entry_id", "id"],
    listTag: "entries:list",
    structuralColumns: ["slug", "status", "type", "listed", "published_at", "locale"],
    listVisibleColumns: ["title", "summary"],
    structural: true,
    structuralTag: "entries",
  });
  registerTableProvenance({
    table: "entry_embeds",
    entityIdColumns: ["entry_id"],
    entityTagPrefix: "entry",
  });
  registerTableProvenance({
    table: "comments",
    entityIdColumns: ["entry_id"],
    entityTagPrefix: "comments:entry",
    publicColumns: ["status", "content", "content_html", "author_name", "entry_id"],
    insertRequireColumn: "status",
    insertRequireValue: "approved",
  });
  registerTableProvenance({ table: "entry_stats", ignore: true, privateFallback: true });
  registerTableProvenance({ tablePrefix: "analytics_", ignore: true, privateFallback: true });
  registerSettingProvenance({ key: "entries.config", structural: true });
}

function createSqliteD1(sqlite: Database): D1Database {
  const mkStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => mkStmt(sql, values),
      all: async () => ({
        success: true,
        results: sqlite.prepare(sql).all(...(params as never[])),
        meta: {},
      }),
      first: async () => sqlite.prepare(sql).get(...(params as never[])) ?? null,
      run: async () => {
        const res = sqlite.prepare(sql).run(...(params as never[]));
        return { success: true, results: [], meta: { changes: res.changes } };
      },
    }) as unknown as D1PreparedStatement;

  return {
    prepare: (sql: string) => mkStmt(sql),
    batch: async (stmts: D1PreparedStatement[]) => {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
    exec: async (sql: string) => {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;
}

describe("input provenance engine", () => {
  beforeEach(() => {
    resetProvenanceRegistry();
    registerSampleBlogRules();
  });

  test("createFieldTraceProxy traces top-level and nested reads with clean colon/dot syntax", () => {
    const deps = new Set<string>();
    const site = createFieldTraceProxy(
      {
        siteName: "OpenRin",
        siteFooter: "© 2026",
        i18n: { defaultLocale: "zh-CN", enabledLocales: ["zh-CN", "en"] },
        publicSettings: { entries: { postPermalinkFormat: "slug" } },
      },
      "site",
      deps,
    );

    expect(site.siteName).toBe("OpenRin");
    expect(site.i18n.defaultLocale).toBe("zh-CN");
    expect(site.publicSettings.entries.postPermalinkFormat).toBe("slug");

    expect(deps.has("site:siteName")).toBe(true);
    expect(deps.has("site:i18n.defaultLocale")).toBe(true);
    expect(deps.has("site:publicSettings.entries.postPermalinkFormat")).toBe(true);
    expect(deps.has("site:siteFooter")).toBe(false);
  });

  test("traceJsonSettingRead replaces coarse setting tag with field-level proxy tags", () => {
    const deps = new Set<string>(["setting:comments.config"]);
    const cfg = traceJsonSettingRead(
      "comments.config",
      {
        gravatarEnabled: true,
        gravatarBaseUrl: "https://gravatar.com/avatar/",
        cooldownSeconds: 20,
      },
      deps,
    );

    expect(cfg.gravatarEnabled).toBe(true);
    expect(deps.has("setting:comments.config")).toBe(false);
    expect(deps.has("setting:comments.config.gravatarEnabled")).toBe(true);
    expect(deps.has("setting:comments.config.cooldownSeconds")).toBe(false);
  });

  test("recordSettingDiffTags emits exact changed JSON fields and ignores cache.epoch", () => {
    const tracker = createWriteProvenanceTracker();
    recordSettingDiffTags(
      "comments.config",
      JSON.stringify({ gravatarEnabled: true, cooldownSeconds: 20 }),
      { gravatarEnabled: true, cooldownSeconds: 60 },
      false,
      tracker,
    );
    expect([...tracker.mutatedTags]).toEqual(["setting:comments.config.cooldownSeconds"]);

    const epochTracker = createWriteProvenanceTracker();
    recordSettingDiffTags("cache.epoch", "1", 2, true, epochTracker);
    expect(epochTracker.mutatedTags.size).toBe(0);

    const publicTracker = createWriteProvenanceTracker();
    recordSettingDiffTags("site.name", JSON.stringify("Old"), "New", true, publicTracker);
    expect(publicTracker.mutatedTags.has("site:siteName")).toBe(true);

    const entriesCfgTracker = createWriteProvenanceTracker();
    recordSettingDiffTags("entries.config", "{}", { permalink: "id" }, true, entriesCfgTracker);
    expect(entriesCfgTracker.structuralTables.has("setting:entries.config")).toBe(true);
  });

  test("SQL read tracer supports site_settings IN (...) and broad is_public scans", () => {
    const deps = new Set<string>();
    recordReadForStatement(
      "SELECT key, value_json FROM site_settings WHERE key IN (?, ?)",
      ["theme.active", "site.name"],
      [],
      deps,
    );
    expect(deps.has("setting:theme.active")).toBe(true);
    expect(deps.has("setting:site.name")).toBe(true);

    const litDeps = new Set<string>();
    recordReadForStatement(
      "SELECT key, value_json FROM site_settings WHERE key IN ('site.head', 'cache.epoch', 'site.footer')",
      [],
      [],
      litDeps,
    );
    expect(litDeps.has("setting:site.head")).toBe(true);
    expect(litDeps.has("setting:site.footer")).toBe(true);
    expect(litDeps.has("setting:cache.epoch")).toBe(false);

    const broadDeps = new Set<string>();
    recordReadForStatement(
      "SELECT key, value_json FROM site_settings WHERE is_public = 1",
      [],
      [],
      broadDeps,
    );
    expect(broadDeps.has("table:site_settings")).toBe(true);
  });

  test("SQL read tracer strips CTEs, tracks registered entity rules, users columns, and plugin_kv", () => {
    const deps = new Set<string>();
    recordReadForStatement(
      "WITH ranked AS (SELECT id FROM entries WHERE slug = ?) SELECT e.id FROM ranked r JOIN entry_translations et ON et.entry_id = r.id WHERE r.id = ?",
      ["hello", 42],
      [{ id: 42 }],
      deps,
    );
    expect(deps.has("entry:42")).toBe(true);
    expect(deps.has("table:ranked")).toBe(false);

    recordReadForStatement(
      "SELECT id FROM comments WHERE entry_id = ? AND status = 'approved'",
      [42],
      [],
      deps,
    );
    expect(deps.has("comments:entry:42")).toBe(true);

    recordReadForStatement(
      "SELECT u.display_name, u.avatar_url FROM users u WHERE u.id = 1",
      [],
      [],
      deps,
    );
    expect(deps.has("table:users.display_name")).toBe(true);
    expect(deps.has("table:users.avatar_url")).toBe(true);
    expect(deps.has("table:users.last_login_at")).toBe(false);

    recordReadForStatement(
      "SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ?",
      ["friends", "notice"],
      [],
      deps,
    );
    expect(deps.has("kv:friends:notice")).toBe(true);
  });

  test("SQL write tracer uses registered provenance rules and supports disposer cleanup", () => {
    const bodyTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "UPDATE entry_translations SET content_md = ?, rendered_html = ?, updated_at = ? WHERE entry_id = ? AND locale = ?",
      ["hi", "<p>hi</p>", "now", 7, "en"],
      [],
      bodyTracker,
    );
    expect([...bodyTracker.mutatedTags]).toEqual(["entry:7"]);
    expect(bodyTracker.structuralTables.size).toBe(0);

    const titleTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "UPDATE entry_translations SET title = ?, updated_at = ? WHERE entry_id = ?",
      ["New Title", "now", 7],
      [],
      titleTracker,
    );
    expect(titleTracker.mutatedTags.has("entry:7")).toBe(true);
    expect(titleTracker.mutatedTags.has("entries:list")).toBe(true);
    expect(titleTracker.structuralTables.size).toBe(0);

    const slugTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "UPDATE entries SET slug = ?, updated_at = ? WHERE id = ?",
      ["new-slug", "now", 7],
      [],
      slugTracker,
    );
    expect(slugTracker.mutatedTags.has("entry:7")).toBe(true);
    expect(slugTracker.mutatedTags.has("entries:list")).toBe(true);
    expect(slugTracker.structuralTables.has("entries")).toBe(true);

    const embedTracker = createWriteProvenanceTracker();
    recordWriteForStatement("DELETE FROM entry_embeds WHERE entry_id = ?", [7], [], embedTracker);
    expect([...embedTracker.mutatedTags]).toEqual(["entry:7"]);
    expect(embedTracker.structuralTables.size).toBe(0);

    const pendingCommentTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO comments (entry_id, content, status) VALUES (?, ?, ?)",
      [7, "spam?", "pending"],
      [],
      pendingCommentTracker,
    );
    expect(pendingCommentTracker.mutatedTags.size).toBe(0);

    const approvedCommentTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO comments (entry_id, content, status) VALUES (?, ?, 'approved')",
      [7, "nice!"],
      [],
      approvedCommentTracker,
    );
    expect([...approvedCommentTracker.mutatedTags]).toEqual(["comments:entry:7"]);

    // Non-plugin_* third-party table can register structural rule and dispose cleanly
    const dispose = registerTableProvenance({ table: "custom_links", structural: true });
    const linkTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO custom_links (url) VALUES ('https://a.test')",
      [],
      [],
      linkTracker,
    );
    expect(linkTracker.structuralTables.has("custom_links")).toBe(true);
    dispose();
    const afterDispose = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO custom_links (url) VALUES ('https://b.test')",
      [],
      [],
      afterDispose,
    );
    expect(afterDispose.structuralTables.has("custom_links")).toBe(false);

    const loginTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "UPDATE users SET last_login_at = ? WHERE id = ?",
      ["now", 1],
      [],
      loginTracker,
    );
    expect([...loginTracker.mutatedTags]).toEqual(["table:users.last_login_at"]);
    expect(isPublicFallbackTag("table:users.last_login_at")).toBe(false);
    expect(isPublicFallbackTag("table:users.display_name")).toBe(true);
  });

  test("wrapD1ForReadTrace/WriteTrace and page_input_deps reverse index lookup & overflow", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE page_input_deps (tag TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (tag, path));
      CREATE INDEX idx_page_input_deps_path ON page_input_deps (path);
      CREATE TABLE plugin_custom_items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      INSERT INTO plugin_custom_items (id, name) VALUES (1, 'alpha');
    `);
    const db = createSqliteD1(sqlite);

    const deps = new Set<string>();
    const readDb = wrapD1ForReadTrace(db, deps);
    await readDb.prepare("SELECT id, name FROM plugin_custom_items").all();
    expect(deps.has("table:plugin_custom_items")).toBe(true);

    await replacePageInputDeps(db, [
      { path: "/custom", tags: [...deps] },
      { path: "/about", tags: ["site:siteName"] },
    ]);

    const tracker = createWriteProvenanceTracker();
    const writeDb = wrapD1ForWriteTrace(db, tracker);
    await writeDb.prepare("INSERT INTO plugin_custom_items (name) VALUES (?)").bind("beta").run();
    expect(tracker.mutatedTags.has("table:plugin_custom_items")).toBe(true);
    expect(tracker.structuralTables.has("plugin_custom_items")).toBe(true);

    const lookup = await lookupAffectedPages(db, [...tracker.mutatedTags]);
    expect(lookup).toEqual({ paths: ["/custom"], overflow: false, hasIndex: true });

    const miss = await lookupAffectedPages(db, ["table:notification_channels"]);
    expect(miss).toEqual({ paths: [], overflow: false, hasIndex: true });

    await deletePageInputDeps(db, ["/custom"]);
    const afterDelete = await lookupAffectedPages(db, ["table:plugin_custom_items"]);
    expect(afterDelete).toEqual({ paths: [], overflow: false, hasIndex: true });
  });

  test("replacePageInputDeps normalizes tags and performs diff-based writes (0 writes on unchanged)", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE page_input_deps (tag TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (tag, path));
      CREATE INDEX idx_page_input_deps_path ON page_input_deps (path);
    `);

    const writeSqls: string[] = [];
    const baseDb = createSqliteD1(sqlite);
    const countingDb = {
      prepare: (sql: string) => {
        const wrapStmt = (inner: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind: (...values: unknown[]) => wrapStmt(inner.bind(...values)),
            all: async () => {
              if (/^\s*(INSERT|DELETE|UPDATE|REPLACE)\b/i.test(sql)) writeSqls.push(sql);
              return inner.all();
            },
            first: () => inner.first(),
            run: async () => {
              if (/^\s*(INSERT|DELETE|UPDATE|REPLACE)\b/i.test(sql)) writeSqls.push(sql);
              return inner.run();
            },
          }) as unknown as D1PreparedStatement;
        return wrapStmt(baseDb.prepare(sql));
      },
      batch: (stmts: D1PreparedStatement[]) => baseDb.batch(stmts),
      exec: (sql: string) => baseDb.exec(sql),
    } as unknown as D1Database;

    const rawTags = [
      "site:siteName",
      "site:siteFaviconVariants.sm",
      "site:siteFaviconVariants.md",
      "site:siteAvatarVariants.lg",
      "site:modules.friends",
      "site:modules.entries",
      "site:themeSettings.accentColor",
      "site:i18n.defaultLocale",
      "site:cacheEpoch",
      "site:initialized",
      "site:activeThemeId",
      "table:entry_stats",
      "table:analytics_events",
      "table:audit_logs",
      "entry:42",
    ];
    expect(normalizePageInputDepTags(rawTags).sort()).toEqual([
      "entry:42",
      "site:siteAvatarVariants",
      "site:siteFaviconVariants",
      "site:siteName",
    ]);

    await replacePageInputDeps(countingDb, [{ path: "/post/hello", tags: rawTags }]);
    expect(writeSqls.length).toBe(1);

    writeSqls.length = 0;
    await replacePageInputDeps(countingDb, [{ path: "/post/hello", tags: rawTags }]);
    expect(writeSqls.length).toBe(0);

    writeSqls.length = 0;
    await replacePageInputDeps(countingDb, [
      {
        path: "/post/hello",
        tags: ["site:siteName", "site:siteFaviconVariants.sm", "entry:42", "entry:99"],
      },
    ]);
    expect(writeSqls.length).toBe(2);
    expect(writeSqls.some((s) => s.startsWith("DELETE"))).toBe(true);
    expect(writeSqls.some((s) => s.startsWith("INSERT"))).toBe(true);
  });

  test("ignores registered telemetry tables while preserving auth tracking and theme/footer/publicSettings tags", () => {
    const readDeps = new Set<string>();
    for (const sql of [
      "SELECT pv, hll_data FROM entry_stats WHERE entry_id = 1",
      "SELECT * FROM analytics_events ORDER BY ts DESC LIMIT 10",
      "SELECT * FROM analytics_buckets LIMIT 10",
      "SELECT * FROM analytics_rollups LIMIT 10",
      "SELECT * FROM audit_logs LIMIT 10",
    ]) {
      recordReadForStatement(sql, [], [], readDeps);
    }
    expect([...readDeps]).toEqual([]);

    const writeTracker = createWriteProvenanceTracker();
    for (const sql of [
      "UPDATE entry_stats SET pv = pv + 1 WHERE entry_id = 1",
      "INSERT INTO analytics_events (ts, metric, path, region, ip) VALUES (1, 1, '/', '', '')",
      "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES (1, 1, 1, 1, '/', 1)",
      "INSERT INTO analytics_rollups (tier, bucket_ts, visits, comments, payload) VALUES (1, 1, 1, 0, X'00')",
      "INSERT INTO audit_logs (action) VALUES ('login')",
    ]) {
      recordWriteForStatement(sql, [], [], writeTracker);
    }
    expect([...writeTracker.mutatedTags]).toEqual([]);
    expect([...writeTracker.structuralTables]).toEqual([]);

    const authTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO sessions (id, user_id) VALUES ('a', 1)",
      [],
      [],
      authTracker,
    );
    recordWriteForStatement(
      "UPDATE api_tokens SET revoked_at = 'now' WHERE id = 1",
      [],
      [],
      authTracker,
    );
    recordWriteForStatement("DELETE FROM oauth_accounts WHERE user_id = 1", [], [], authTracker);
    expect(authTracker.mutatedTags.has("table:sessions")).toBe(true);
    expect(authTracker.mutatedTags.has("table:api_tokens")).toBe(true);
    expect(authTracker.mutatedTags.has("table:oauth_accounts")).toBe(true);

    const themeTracker = createWriteProvenanceTracker();
    recordSettingDiffTags(
      "theme.settings.classic",
      JSON.stringify({ accentColor: "#111" }),
      { accentColor: "#222" },
      true,
      themeTracker,
    );
    expect(themeTracker.structuralTables.has("setting:theme.settings.classic")).toBe(true);

    const footerTracker = createWriteProvenanceTracker();
    recordSettingDiffTags(
      "site.footer",
      JSON.stringify({ footerHtml: "old" }),
      { footerHtml: "new" },
      true,
      footerTracker,
    );
    expect(footerTracker.mutatedTags.has("site:siteFooter")).toBe(true);
    expect(footerTracker.mutatedTags.has("site:footerHtml")).toBe(true);

    const rawFooterTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "UPDATE site_settings SET value_json = '{}' WHERE key = ?",
      ["site.footer"],
      [],
      rawFooterTracker,
    );
    expect(rawFooterTracker.mutatedTags.has("site:siteFooter")).toBe(true);
    expect(rawFooterTracker.mutatedTags.has("site:footerHtml")).toBe(true);

    expect(isPublicFallbackTag("table:entry_stats")).toBe(false);

    const pubPluginTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, is_public = 1",
      ["downloads.settings", JSON.stringify({ showPublicPage: true }), "2026-12-22T00:00:00.000Z"],
      [],
      pubPluginTracker,
    );
    expect(pubPluginTracker.mutatedTags.has("setting:downloads.settings")).toBe(true);
    expect(pubPluginTracker.mutatedTags.has("site:publicSettings")).toBe(true);
    expect(pubPluginTracker.mutatedTags.has("site:publicSettings.downloads.settings")).toBe(true);
    expect(
      pubPluginTracker.mutatedTags.has("site:publicSettings.downloads.settings.showPublicPage"),
    ).toBe(true);

    const privPluginTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      ["downloads.secret", JSON.stringify({ token: "x" }), "2026-12-22T00:00:00.000Z"],
      [],
      privPluginTracker,
    );
    expect(privPluginTracker.mutatedTags.has("setting:downloads.secret")).toBe(true);
    expect(privPluginTracker.mutatedTags.has("site:publicSettings")).toBe(false);

    const diffTracker = createWriteProvenanceTracker();
    recordSettingDiffTags(
      "polls.settings",
      JSON.stringify({ showPublicPage: false }),
      { showPublicPage: true },
      true,
      diffTracker,
    );
    expect(diffTracker.mutatedTags.has("site:publicSettings")).toBe(true);
    expect(diffTracker.mutatedTags.has("site:publicSettings.polls.settings")).toBe(true);
    expect(diffTracker.mutatedTags.has("site:publicSettings.polls.settings.showPublicPage")).toBe(
      true,
    );
  });

  test("ignores kernel plugin_tables writes/reads and does not mark plugin_kv writes structural", () => {
    const insertTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name, created_at) VALUES (?, ?, ?)",
      ["mailbox", "plugin_mailbox_messages", "2026-12-22T03:35:00.000Z"],
      [],
      insertTracker,
    );
    expect([...insertTracker.mutatedTags]).toEqual([]);
    expect([...insertTracker.structuralTables]).toEqual([]);

    const deleteTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "DELETE FROM plugin_tables WHERE plugin_id = ?",
      ["mailbox"],
      [],
      deleteTracker,
    );
    expect([...deleteTracker.mutatedTags]).toEqual([]);
    expect([...deleteTracker.structuralTables]).toEqual([]);

    const readDeps = new Set<string>();
    recordReadForStatement(
      "SELECT plugin_id, table_name FROM plugin_tables ORDER BY table_name ASC",
      [],
      [],
      readDeps,
    );
    expect([...readDeps]).toEqual([]);
    expect(normalizePageInputDepTags(["table:plugin_tables", "site:siteName"])).toEqual([
      "site:siteName",
    ]);

    const kvInsertTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO plugin_kv (plugin_id, key, value_json) VALUES (?, ?, ?)",
      ["demo-mode", "dirty", "true"],
      [],
      kvInsertTracker,
    );
    expect([...kvInsertTracker.mutatedTags]).toEqual(["kv:demo-mode:dirty"]);
    expect([...kvInsertTracker.structuralTables]).toEqual([]);

    const kvDeleteTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?",
      ["demo-mode", "dirty"],
      [],
      kvDeleteTracker,
    );
    expect([...kvDeleteTracker.mutatedTags]).toEqual(["kv:demo-mode:dirty"]);
    expect([...kvDeleteTracker.structuralTables]).toEqual([]);

    const disposeMailbox = registerTableProvenance({
      tablePrefix: "plugin_mailbox_",
      ignore: true,
      privateFallback: true,
    });
    try {
      const mbTracker = createWriteProvenanceTracker();
      recordWriteForStatement(
        "INSERT INTO plugin_mailbox_messages (mailbox_id, subject) VALUES (?, ?)",
        [1, "hi"],
        [],
        mbTracker,
      );
      expect([...mbTracker.mutatedTags]).toEqual([]);
      expect([...mbTracker.structuralTables]).toEqual([]);
    } finally {
      disposeMailbox();
    }
  });

  test("syncPageInputDepsInR2 and lookupAffectedPages(..., bucket) avoid D1 writes/reads and fall back when absent", async () => {
    const store = new Map<string, string>();
    let puts = 0;
    let gets = 0;
    const bucket = {
      async get(key: string) {
        gets += 1;
        const val = store.get(key);
        if (val === undefined) return null;
        return { text: async () => val };
      },
      async put(key: string, value: string) {
        puts += 1;
        store.set(key, value);
        return {};
      },
    } as unknown as R2Bucket;

    let d1Calls = 0;
    const throwingDb = {
      prepare() {
        d1Calls += 1;
        return {
          bind() {
            return this;
          },
          async all() {
            return { results: [{ path: "/legacy-d1" }] };
          },
          async first() {
            return { hit: 1 };
          },
        };
      },
    } as unknown as D1Database;

    // Missing R2 object falls back to D1
    const fallback = await lookupAffectedPages(throwingDb, ["entry:1"], 200, bucket);
    expect(fallback).toEqual({ paths: ["/legacy-d1"], overflow: false, hasIndex: true });
    expect(d1Calls).toBe(1);

    // Writing deps stores in R2 with 0 D1 calls; identical write skips put
    d1Calls = 0;
    expect(
      await syncPageInputDepsInR2(bucket, [
        { path: "/post/a", tags: ["entry:1", "site:siteName", "table:plugin_tables"] },
        { path: "/post/b", tags: ["entry:2", "site:siteName"] },
      ]),
    ).toBe(true);
    expect(puts).toBe(1);
    expect(d1Calls).toBe(0);
    expect(store.has(PAGE_INPUT_DEPS_R2_KEY)).toBe(true);

    // Identical tags -> no put
    expect(
      await syncPageInputDepsInR2(bucket, [
        { path: "/post/a", tags: ["site:siteName", "entry:1"] },
      ]),
    ).toBe(false);
    expect(puts).toBe(1);

    // Lookup hits R2 with 0 D1 calls
    const hit = await lookupAffectedPages(throwingDb, ["entry:1"], 200, bucket);
    expect(hit).toEqual({ paths: ["/post/a"], overflow: false, hasIndex: true });
    expect(d1Calls).toBe(0);

    // Overflow enforced cleanly
    const overflow = await lookupAffectedPages(throwingDb, ["site:siteName"], 1, bucket);
    expect(overflow).toEqual({ paths: [], overflow: true, hasIndex: true });
    expect(d1Calls).toBe(0);

    // Delete removes path cleanly
    expect(await syncPageInputDepsInR2(bucket, [], ["/post/a"])).toBe(true);
    const afterDelete = await lookupAffectedPages(throwingDb, ["entry:1"], 200, bucket);
    expect(afterDelete).toEqual({ paths: [], overflow: false, hasIndex: true });
    expect(gets).toBeGreaterThan(0);
  });

  test("ServerPluginHost eagerly ignores plugin_* tables for affectsPublicSite: false plugins without activation", () => {
    let activated = 0;
    const makePlugin = (id: string, affectsPublicSite?: boolean) => ({
      id,
      defaultEnabled: true,
      manifest: {
        id,
        name: id,
        description: "",
        defaultEnabled: true,
        ...(affectsPublicSite !== undefined ? { affectsPublicSite } : {}),
        slots: [],
      },
      load: async () => ({
        id,
        name: id,
        defaultEnabled: true,
        apply() {
          activated += 1;
        },
      }),
    });

    new ServerPluginHost(new Router(), {} as D1Database, [
      makePlugin("mailbox", false),
      makePlugin("demo-tools", false),
      makePlugin("public-widget", true),
      makePlugin("legacy-unknown"),
    ]);

    expect(activated).toBe(0);

    // Private plugin tables are ignored across reads & writes immediately
    for (const sql of [
      "INSERT INTO plugin_mailbox_messages (mailbox_id, subject) VALUES (?, ?)",
      "UPDATE plugin_mailbox_mailboxes SET label = ? WHERE id = ?",
      "DELETE FROM plugin_mailbox_attachments WHERE message_id = ?",
      "DELETE FROM plugin_demo_tools_logs WHERE id = ?",
    ]) {
      const tracker = createWriteProvenanceTracker();
      recordWriteForStatement(sql, [1, "x"], [], tracker);
      expect([...tracker.mutatedTags]).toEqual([]);
      expect([...tracker.structuralTables]).toEqual([]);
    }
    const readDeps = new Set<string>();
    recordReadForStatement("SELECT id FROM plugin_mailbox_messages", [], [], readDeps);
    expect([...readDeps]).toEqual([]);
    expect(isPublicFallbackTag("table:plugin_mailbox_messages")).toBe(false);
    expect(isPublicFallbackTag("table:plugin_demo_tools_logs")).toBe(false);

    // Explicit registerTableProvenance takes precedence over default private prefix
    const disposeOverride = registerTableProvenance({
      table: "plugin_mailbox_public_banner",
      structural: true,
    });
    try {
      const overrideTracker = createWriteProvenanceTracker();
      recordWriteForStatement(
        "INSERT INTO plugin_mailbox_public_banner (title) VALUES (?)",
        ["hi"],
        [],
        overrideTracker,
      );
      expect([...overrideTracker.mutatedTags]).toEqual(["table:plugin_mailbox_public_banner"]);
      expect([...overrideTracker.structuralTables]).toEqual(["plugin_mailbox_public_banner"]);
    } finally {
      disposeOverride();
    }

    // Public and unspecified plugins continue to track structuralTables
    for (const table of ["plugin_public_widget_items", "plugin_legacy_unknown_items"]) {
      const tracker = createWriteProvenanceTracker();
      recordWriteForStatement(`INSERT INTO ${table} (id) VALUES (?)`, [1], [], tracker);
      expect([...tracker.mutatedTags]).toEqual([`table:${table}`]);
      expect([...tracker.structuralTables]).toEqual([table]);
    }
  });

  test("site_settings tracks unscoped DELETE as structural and parses multi-row VALUES inserts accurately", () => {
    const bulkDeleteTracker = createWriteProvenanceTracker();
    recordWriteForStatement("DELETE FROM site_settings", [], [], bulkDeleteTracker);
    expect([...bulkDeleteTracker.mutatedTags]).toEqual(["table:site_settings"]);
    expect([...bulkDeleteTracker.structuralTables]).toEqual(["site_settings"]);

    const scopedDeleteTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "DELETE FROM site_settings WHERE key = 'site.head'",
      [],
      [],
      scopedDeleteTracker,
    );
    expect([...scopedDeleteTracker.mutatedTags]).toEqual(["site:siteHead"]);
    expect([...scopedDeleteTracker.structuralTables]).toEqual([]);

    const multiInsertTracker = createWriteProvenanceTracker();
    const now = "2026-12-22T00:00:00.000Z";
    recordWriteForStatement(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?), ('site.name', ?, 1, ?), (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?)",
      [
        "cache.epoch",
        "5",
        1,
        now,
        JSON.stringify("Rin Demo"),
        now,
        "theme.active",
        JSON.stringify("shiue"),
        1,
        now,
        "i18n.config",
        JSON.stringify({ defaultLocale: "zh-CN" }),
        1,
        now,
        "modules.states",
        JSON.stringify({ mailbox: true }),
        1,
        now,
      ],
      [],
      multiInsertTracker,
    );
    expect(multiInsertTracker.mutatedTags.has("site:siteName")).toBe(true);
    expect(multiInsertTracker.mutatedTags.has("site:theme")).toBe(true);
    expect(multiInsertTracker.mutatedTags.has("site:i18n")).toBe(true);
    expect(multiInsertTracker.mutatedTags.has("site:modules")).toBe(true);
    expect(multiInsertTracker.mutatedTags.has("setting:cache.epoch")).toBe(false);
    expect([...multiInsertTracker.structuralTables].sort()).toEqual([
      "setting:i18n.config",
      "setting:modules.states",
      "setting:theme.active",
    ]);

    const insertSelectTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) SELECT key, value_json, is_public, updated_at FROM site_settings_backup",
      [],
      [],
      insertSelectTracker,
    );
    expect([...insertSelectTracker.mutatedTags]).toEqual(["table:site_settings"]);
    expect([...insertSelectTracker.structuralTables]).toEqual(["site_settings"]);
  });

  test("lookupAffectedPages falls back to legacy table:<name> tags for unmatched entity tags (R2 and D1)", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE page_input_deps (tag TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (tag, path));
      CREATE INDEX idx_page_input_deps_path ON page_input_deps (path);
    `);
    const db = createSqliteD1(sqlite);

    const store = new Map<string, string>();
    const bucket = {
      async get(key: string) {
        const val = store.get(key);
        if (val === undefined) return null;
        return { text: async () => val } as unknown as R2ObjectBody;
      },
      async put(key: string, value: string) {
        store.set(key, value);
        return {} as R2Object;
      },
    } as unknown as R2Bucket;

    // Legacy index: both posts still indexed under table:comments
    await syncPageInputDepsInR2(bucket, [
      { path: "/post/a", tags: ["site:siteName", "table:comments"] },
      { path: "/post/b", tags: ["site:siteName", "table:comments"] },
    ]);
    await replacePageInputDeps(db, [
      { path: "/post/a", tags: ["site:siteName", "table:comments"] },
      { path: "/post/b", tags: ["site:siteName", "table:comments"] },
    ]);

    const r2Legacy = await lookupAffectedPages(db, ["comments:entry:42"], 200, bucket);
    expect([...r2Legacy.paths].sort()).toEqual(["/post/a", "/post/b"]);
    expect(r2Legacy.overflow).toBe(false);
    expect(r2Legacy.hasIndex).toBe(true);

    const d1Legacy = await lookupAffectedPages(db, ["comments:entry:42"], 200);
    expect([...d1Legacy.paths].sort()).toEqual(["/post/a", "/post/b"]);
    expect(d1Legacy.overflow).toBe(false);
    expect(d1Legacy.hasIndex).toBe(true);

    // Legacy overflow
    const r2Overflow = await lookupAffectedPages(db, ["comments:entry:42"], 1, bucket);
    expect(r2Overflow).toEqual({ paths: [], overflow: true, hasIndex: true });
    const d1Overflow = await lookupAffectedPages(db, ["comments:entry:42"], 1);
    expect(d1Overflow).toEqual({ paths: [], overflow: true, hasIndex: true });

    // Mixed migration state: /post/1 migrated, /post/2 still legacy
    store.clear();
    await syncPageInputDepsInR2(bucket, [
      { path: "/post/1", tags: ["site:siteName", "comments:entry:1"] },
      { path: "/post/2", tags: ["site:siteName", "table:comments"] },
    ]);
    await replacePageInputDeps(db, [
      { path: "/post/1", tags: ["site:siteName", "comments:entry:1"] },
      { path: "/post/2", tags: ["site:siteName", "table:comments"] },
    ]);
    // Remove stale table:comments from /post/1 and stale /post/a, /post/b in D1
    await deletePageInputDeps(db, ["/post/a", "/post/b"]);

    expect((await lookupAffectedPages(db, ["comments:entry:1"], 200, bucket)).paths).toEqual([
      "/post/1",
    ]);
    expect((await lookupAffectedPages(db, ["comments:entry:1"], 200)).paths).toEqual(["/post/1"]);

    expect((await lookupAffectedPages(db, ["comments:entry:2"], 200, bucket)).paths).toEqual([
      "/post/2",
    ]);
    expect((await lookupAffectedPages(db, ["comments:entry:2"], 200)).paths).toEqual(["/post/2"]);

    // Mixed batch with non-entity hit alongside unmatched entity tag
    expect(
      [
        ...(await lookupAffectedPages(db, ["site:siteName", "comments:entry:2"], 200, bucket))
          .paths,
      ].sort(),
    ).toEqual(["/post/1", "/post/2"]);
    expect(
      [
        ...(await lookupAffectedPages(db, ["comments:entry:1", "comments:entry:2"], 200, bucket))
          .paths,
      ].sort(),
    ).toEqual(["/post/1", "/post/2"]);
    expect(
      [
        ...(await lookupAffectedPages(db, ["comments:entry:1", "comments:entry:2"], 200)).paths,
      ].sort(),
    ).toEqual(["/post/1", "/post/2"]);

    // Fully migrated state: no false positives for unmatched entry id
    await syncPageInputDepsInR2(bucket, [
      { path: "/post/2", tags: ["site:siteName", "comments:entry:2"] },
    ]);
    await replacePageInputDeps(db, [
      { path: "/post/2", tags: ["site:siteName", "comments:entry:2"] },
    ]);

    expect(await lookupAffectedPages(db, ["comments:entry:999"], 200, bucket)).toEqual({
      paths: [],
      overflow: false,
      hasIndex: true,
    });
    expect(await lookupAffectedPages(db, ["comments:entry:999"], 200)).toEqual({
      paths: [],
      overflow: false,
      hasIndex: true,
    });
  });

  test("ignores site_assets in recordWriteForStatement while dropping auth/asset tags from page deps", () => {
    const tracker = createWriteProvenanceTracker();
    recordWriteForStatement("DELETE FROM site_assets WHERE key = ?", ["k"], [], tracker);
    expect([...tracker.mutatedTags]).toEqual([]);
    expect([...tracker.structuralTables]).toEqual([]);

    // Auth tables remain tracked on WriteProvenanceTracker for api.ts cache invalidation,
    // but are stripped from page_input_deps and rejected by isPublicFallbackTag.
    recordWriteForStatement("DELETE FROM sessions WHERE expires_at < ?", ["x"], [], tracker);
    recordWriteForStatement(
      "UPDATE api_tokens SET last_used_at = ? WHERE id = ?",
      ["x", 1],
      [],
      tracker,
    );
    recordWriteForStatement("INSERT INTO oauth_accounts (user_id) VALUES (?)", [1], [], tracker);
    expect([...tracker.mutatedTags].sort()).toEqual([
      "table:api_tokens",
      "table:oauth_accounts",
      "table:sessions",
    ]);
    expect(normalizePageInputDepTags([...tracker.mutatedTags])).toEqual([]);
    for (const tag of tracker.mutatedTags) {
      expect(isPublicFallbackTag(tag)).toBe(false);
    }
  });

  test("syncPageInputDepsInR2 skips malformed index and enforces etag CAS with bounded retry", async () => {
    let raw: string | null = "{not-valid-json";
    let etag = "etag-1";
    let puts = 0;
    const seenOnlyIf: Array<R2Conditional | undefined> = [];
    const bucket = {
      async get() {
        if (raw === null) return null;
        return { etag, text: async () => raw } as unknown as R2ObjectBody;
      },
      async put(_key: string, value: string, opts?: R2PutOptions) {
        puts += 1;
        seenOnlyIf.push(opts?.onlyIf as R2Conditional | undefined);
        raw = value;
        etag = `etag-${puts + 1}`;
        return { etag } as R2Object;
      },
    } as unknown as R2Bucket;

    const origWarn = console.warn;
    console.warn = () => {};
    try {
      expect(await syncPageInputDepsInR2(bucket, [{ path: "/a", tags: ["entry:1"] }])).toBe(false);
      expect(puts).toBe(0);
      expect(raw).toBe("{not-valid-json");

      raw = JSON.stringify({ version: 1, byPath: [] });
      expect(await syncPageInputDepsInR2(bucket, [{ path: "/a", tags: ["entry:1"] }])).toBe(false);
      expect(puts).toBe(0);
    } finally {
      console.warn = origWarn;
    }

    // Create path uses etagDoesNotMatch: "*"
    raw = null;
    expect(await syncPageInputDepsInR2(bucket, [{ path: "/a", tags: ["entry:1"] }])).toBe(true);
    expect(seenOnlyIf[0]).toEqual({ etagDoesNotMatch: "*" });

    // Update path uses etagMatches and retries on null CAS conflict
    let conflictsLeft = 2;
    const casBucket = {
      async get() {
        return {
          etag,
          text: async () => raw ?? '{"version":1,"byPath":{}}',
        } as unknown as R2ObjectBody;
      },
      async put(_key: string, value: string, opts?: R2PutOptions) {
        seenOnlyIf.push(opts?.onlyIf as R2Conditional | undefined);
        if (conflictsLeft > 0) {
          conflictsLeft -= 1;
          etag = `etag-conflict-${conflictsLeft}`;
          return null;
        }
        raw = value;
        etag = "etag-final";
        return { etag } as R2Object;
      },
    } as unknown as R2Bucket;

    expect(await syncPageInputDepsInR2(casBucket, [{ path: "/b", tags: ["entry:2"] }])).toBe(true);
    expect(seenOnlyIf.at(-1)).toEqual({ etagMatches: "etag-conflict-0" });

    // Exhausting retries throws
    const alwaysConflictBucket = {
      async get() {
        return {
          etag: "stuck",
          text: async () => '{"version":1,"byPath":{}}',
        } as unknown as R2ObjectBody;
      },
      async put() {
        return null;
      },
    } as unknown as R2Bucket;
    await expect(
      syncPageInputDepsInR2(alwaysConflictBucket, [{ path: "/c", tags: ["entry:3"] }]),
    ).rejects.toThrow(/5 CAS attempts/);
  });
});
