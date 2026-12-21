import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SETTING_KEYS } from "@openrin/core";
import {
  type AdminSettingsSection,
  defineServerPlugin,
  type SettingsUpdatedPayload,
} from "@openrin/plugin-kernel/server";
import type { RinEnv } from "../env.ts";
import { createJsonSettingsSection } from "../host/host-settings-sections.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import { resolveSettingsCacheScope } from "../routes/admin-settings.ts";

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

async function setupEnv(): Promise<{ env: RinEnv; authHeader: string; sqlite: Database }> {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const pat = "rin_pat_test_settings_hooks_token";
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
    sqlite,
  };
}

describe("settings section metadata and lifecycle hooks", () => {
  test("resolveSettingsCacheScope uses section metadata over legacy fallbacks", () => {
    const customSections: AdminSettingsSection[] = [
      createJsonSettingsSection({
        id: "customPublic",
        key: "custom.public",
        defaults: { enabled: false },
        affectsPublicSite: true,
      }),
      createJsonSettingsSection({
        id: "customDynamic",
        key: "custom.dynamic",
        defaults: { title: "", internalFlag: false },
        resolveCacheScope: (input) => (Object.hasOwn(input, "title") ? "custom-scope" : "none"),
      }),
      createJsonSettingsSection({
        id: "turnstile",
        key: "turnstile.override",
        defaults: { debug: false },
        cacheScope: "none",
      }),
    ];

    expect(
      resolveSettingsCacheScope({ sections: { customPublic: { enabled: true } } }, customSections),
    ).toBe("full");
    expect(
      resolveSettingsCacheScope({ sections: { customDynamic: { title: "Hi" } } }, customSections),
    ).toBe("custom-scope");
    expect(
      resolveSettingsCacheScope(
        { sections: { customDynamic: { internalFlag: true } } },
        customSections,
      ),
    ).toBe("none");
    expect(
      resolveSettingsCacheScope(
        { sections: { customDynamic: { title: "Hi" }, customPublic: { enabled: true } } },
        customSections,
      ),
    ).toBe("full");
    // Explicit metadata overrides legacy SITE_WIDE_SETTINGS_SECTIONS fallback
    expect(
      resolveSettingsCacheScope({ sections: { turnstile: { debug: true } } }, customSections),
    ).toBe("none");
    // Two distinct custom scopes escalate to full
    const dualSections: AdminSettingsSection[] = [
      { ...customSections[1]!, id: "secA", resolveCacheScope: () => "scope-a" },
      { ...customSections[1]!, id: "secB", resolveCacheScope: () => "scope-b" },
    ];
    expect(
      resolveSettingsCacheScope({ sections: { secA: { a: 1 }, secB: { b: 2 } } }, dualSections),
    ).toBe("full");
  });

  test("dispatches settings:before-save and settings:updated with responseMeta and suppresses legacy rewrite fallback", async () => {
    const { env, authHeader, sqlite } = await setupEnv();
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0)")
      .run(SETTING_KEYS.STORAGE_S3, JSON.stringify({ s3AccessHost: "https://old.example.test" }));

    const updatedEvents: SettingsUpdatedPayload[] = [];
    let legacyBailCalled = false;

    const testPlugin = defineServerPlugin({
      id: "test-settings-hook",
      defaultEnabled: true,
      apply(ctx) {
        ctx.on("admin:settings-sections", (sections) => [
          ...sections,
          createJsonSettingsSection({
            id: "notes",
            key: "plugin.notes",
            defaults: { noticeMd: "" },
            affectsPublicSite: false,
          }),
          createJsonSettingsSection({
            id: "storage",
            key: SETTING_KEYS.STORAGE_S3,
            defaults: { s3AccessHost: "" },
            affectsPublicSite: false,
          }),
        ]);
        ctx.on("settings:before-save", (payload) => {
          if (payload.sections.notes && typeof payload.sections.notes.noticeMd === "string") {
            return {
              ...payload,
              sections: {
                ...payload.sections,
                notes: {
                  ...payload.sections.notes,
                  noticeMd: payload.sections.notes.noticeMd
                    .replace(/<script>.*?<\/script>/gi, "")
                    .trim(),
                },
              },
            };
          }
          return payload;
        });
        ctx.on("settings:updated", (payload) => {
          updatedEvents.push(payload);
          if (payload.changedSections.storage) {
            payload.responseMeta.mediaUrlRewriteQueued = true;
            payload.responseMeta.customFlag = "handled";
            payload.responseMeta.ok = false;
            payload.responseMeta.cacheEpoch = -1;
          }
        });
        ctx.on(
          "media:start-url-rewrite" as never,
          (() => {
            legacyBailCalled = true;
            return { queued: true };
          }) as never,
        );
      },
    });

    const api = createApiApp({
      plugins: [
        {
          id: "test-settings-hook",
          defaultEnabled: true,
          locked: true,
          manifest: {
            id: "test-settings-hook",
            name: "Hook Test",
            description: "",
            defaultEnabled: true,
            locked: true,
            slots: [],
          },
          load: () => testPlugin,
        },
      ],
    });

    const res = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          sections: {
            notes: { noticeMd: "  Hello <script>bad()</script>World  " },
            storage: { s3AccessHost: "https://new.example.test" },
          },
        }),
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Rin-Cache-Scope")).toBe("none");
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(typeof json.cacheEpoch).toBe("number");
    expect(json.cacheEpoch).toBeGreaterThan(0);
    expect(json.mediaUrlRewriteQueued).toBe(true);
    expect(json.customFlag).toBe("handled");
    expect(legacyBailCalled).toBe(false);

    const row = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'plugin.notes'")
      .get() as { value_json: string };
    expect(JSON.parse(row.value_json)).toEqual({ noticeMd: "Hello World" });

    expect(updatedEvents).toHaveLength(1);
    expect(updatedEvents[0]?.sections).toEqual(["notes", "storage"]);
    expect(updatedEvents[0]?.changedSections.notes).toEqual({ noticeMd: "Hello World" });
    sqlite.close();
  });
});
