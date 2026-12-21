import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  createFieldTraceProxy,
  createWriteProvenanceTracker,
  deletePageInputDeps,
  isPublicFallbackTag,
  lookupAffectedPages,
  recordReadForStatement,
  recordSettingDiffTags,
  recordWriteForStatement,
  replacePageInputDeps,
  traceJsonSettingRead,
  wrapD1ForReadTrace,
  wrapD1ForWriteTrace,
} from "../infra/input-provenance.ts";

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
  });

  test("SQL read tracer strips CTEs, tracks entry point reads, comments, users columns, and plugin_kv", () => {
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

  test("SQL write tracer distinguishes body-only entry edits, pending comments, and login timestamps", () => {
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
});
