import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminSettingsResponse, ApiErrorResponse } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import type { StoredSiteFooter } from "../infra/settings-store.ts";
import { renderSiteFooterHtml } from "../routes/admin-settings-helpers.ts";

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

async function setupTestEnv(): Promise<{ sqlite: Database; env: RinEnv; authHeader: string }> {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const pat = "rin_pat_test_footer_settings_token";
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
    sqlite,
    env: { DB: createTestD1(sqlite) } as unknown as RinEnv,
    authHeader: `Bearer ${pat}`,
  };
}

function readStoredFooter(sqlite: Database): StoredSiteFooter {
  const row = sqlite
    .prepare("SELECT value_json FROM site_settings WHERE key = ?")
    .get(SETTING_KEYS.SITE_FOOTER) as { value_json: string } | undefined;
  expect(row).toBeDefined();
  return JSON.parse(row!.value_json) as StoredSiteFooter;
}

describe("admin settings siteFooter API", () => {
  test("saves large (~15 KB) raw HTML footer verbatim with style, svg, script, onload, and linear-gradient", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv();
    const api = createApiApp();

    const padding = "<!-- custom footer spacing -->\n".repeat(480);
    const rawHtmlFooter = [
      "<style>",
      "    .rin-custom-footer {",
      "      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);",
      "      color: #fff;",
      "    }",
      "</style>",
      '<div class="rin-custom-footer" onload="window.__rinFooterReady = true">',
      '  <svg viewBox="0 0 24 24"><path d="M12 2L2 22h20z" /></svg>',
      "  <span>Custom Footer</span>",
      "</div>",
      padding,
      "<script>",
      "  (function () {",
      "    console.log('footer-boot');",
      "  })();",
      "</script>",
    ].join("\n");

    expect(rawHtmlFooter.length).toBeGreaterThan(15000);
    expect(rawHtmlFooter.length).toBeLessThan(131072);

    const patchRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteFooter: rawHtmlFooter }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    const stored = readStoredFooter(sqlite);
    expect(stored.footerMd).toBe(rawHtmlFooter);
    expect(stored.footerHtml).toBe(rawHtmlFooter);
    expect(stored.footerHtml).toContain("<style>");
    expect(stored.footerHtml).toContain("linear-gradient(135deg, #667eea 0%, #764ba2 100%)");
    expect(stored.footerHtml).toContain("<svg viewBox");
    expect(stored.footerHtml).toContain('onload="window.__rinFooterReady = true"');
    expect(stored.footerHtml).toContain("<script>");

    const getRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(getRes.status).toBe(200);
    const settings = (await getRes.json()) as AdminSettingsResponse;
    expect(settings.siteFooter).toBe(rawHtmlFooter);
  });

  test("renders plain Markdown footer into HTML links without stripping", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv();
    const api = createApiApp();

    const mdFooter = "[ICP](https://beian.miit.gov.cn/)";
    const patchRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteFooter: mdFooter }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);

    const stored = readStoredFooter(sqlite);
    expect(stored.footerMd).toBe(mdFooter);
    expect(stored.footerHtml).toContain('<a href="https://beian.miit.gov.cn/">ICP</a>');
  });

  test("rejects siteFooter longer than 131072 chars with 400 VALIDATION_ERROR and preserves 131072-char raw HTML verbatim", async () => {
    const { sqlite, env, authHeader } = await setupTestEnv();
    const api = createApiApp();

    const oversized = "a".repeat(131073);
    const res = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteFooter: oversized }),
      }),
      env,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as ApiErrorResponse;
    expect(body.error.code).toBe("VALIDATION_ERROR");

    // Exactly 131072 chars of raw HTML succeeds and is stored verbatim
    const prefix =
      '<style>.f{background:linear-gradient(90deg,#000,#fff)}</style><div onload="ok()">';
    const suffix = "</div>";
    const maxLenHtml = `${prefix}${"x".repeat(131072 - prefix.length - suffix.length)}${suffix}`;
    expect(maxLenHtml.length).toBe(131072);
    const maxLenRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ siteFooter: maxLenHtml }),
      }),
      env,
    );
    expect(maxLenRes.status).toBe(200);
    const stored = readStoredFooter(sqlite);
    expect(stored.footerMd).toBe(maxLenHtml);
    expect(stored.footerHtml).toBe(maxLenHtml);
  });

  test("renderSiteFooterHtml returns empty string for blank input", () => {
    expect(renderSiteFooterHtml("")).toBe("");
    expect(renderSiteFooterHtml("   \n\t  ")).toBe("");
  });

  test("renderSiteFooterHtml renders Markdown links, emphasis, code, line breaks, and paragraphs", () => {
    expect(
      renderSiteFooterHtml(
        "[京ICP备00000000号](https://beian.miit.gov.cn/) · **Powered by [Rin](https://example.com/a*b*c?x=1&y=2)**",
      ),
    ).toBe(
      '<p><a href="https://beian.miit.gov.cn/">京ICP备00000000号</a> · <strong>Powered by <a href="https://example.com/a*b*c?x=1&amp;y=2">Rin</a></strong></p>',
    );

    expect(
      renderSiteFooterHtml(
        "Line 1 with *italic* & `**raw** <tag>`\nLine 2: [About](/about) · [HTTP](http://example.org) · [Mail](mailto:hi@example.com)\n\nSecond paragraph with 2 < 3 & 4 > 1",
      ),
    ).toBe(
      '<p>Line 1 with <em>italic</em> &amp; <code>**raw** &lt;tag&gt;</code><br>Line 2: <a href="/about">About</a> · <a href="http://example.org">HTTP</a> · <a href="mailto:hi@example.com">Mail</a></p>\n<p>Second paragraph with 2 &lt; 3 &amp; 4 &gt; 1</p>',
    );

    // Disallowed link schemes are not rendered as anchor tags
    expect(renderSiteFooterHtml("[Click](javascript:alert(1)) [Proto](//evil.test)")).toBe(
      "<p>[Click](javascript:alert(1)) [Proto](//evil.test)</p>",
    );
  });
});
