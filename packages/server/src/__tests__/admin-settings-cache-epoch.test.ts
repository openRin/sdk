import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type AdminSettingsSection, defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "../env.ts";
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

async function setupEnvWithCustomPlugin() {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const pat = "rin_pat_test_cache_epoch_token";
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

  const customPlugin = defineServerPlugin({
    id: "custom-sections",
    apply(ctx) {
      const legacySections: Array<Pick<AdminSettingsSection, "id" | "read" | "write">> = [
        {
          id: "publicDemo",
          read: ({ byKey }) => ({
            label: byKey.get("custom.publicLabel") ?? "",
          }),
          write: ({ input, updates }) => {
            if (input.label !== undefined) {
              updates.push({
                key: "custom.publicLabel",
                value: String(input.label),
                isPublic: true,
              });
            }
          },
        },
        {
          id: "privateDemo",
          read: ({ byKey }) => ({
            token: byKey.get("custom.privateToken") ?? "",
          }),
          write: ({ input, updates }) => {
            if (input.token !== undefined) {
              updates.push({
                key: "custom.privateToken",
                value: String(input.token),
                isPublic: false,
              });
            }
          },
        },
        {
          id: "entries",
          read: ({ byKey }) => ({
            postPermalinkFormat: byKey.get("entries.postPermalinkFormat") ?? "slug",
          }),
          write: ({ input, updates }) => {
            if (input.postPermalinkFormat !== undefined) {
              updates.push({
                key: "entries.postPermalinkFormat",
                value: String(input.postPermalinkFormat),
                isPublic: true,
              });
            }
          },
        },
      ];
      ctx.on("admin:settings-sections", (sections) => [
        ...sections,
        ...(legacySections as unknown as AdminSettingsSection[]),
      ]);
    },
  });

  const api = createApiApp({
    plugins: [
      {
        id: "custom-sections",
        defaultEnabled: true,
        manifest: {
          id: "custom-sections",
          name: "Custom Sections",
          description: "",
          defaultEnabled: true,
          slots: [],
        },
        load: () => customPlugin,
      },
    ],
  });

  return {
    api,
    env: { DB: createTestD1(sqlite) } as unknown as RinEnv,
    authHeader: `Bearer ${pat}`,
  };
}

describe("admin settings cacheEpoch and cacheScope for plugin sections", () => {
  test("resolveSettingsCacheScope treats entries section as full", () => {
    expect(
      resolveSettingsCacheScope({ sections: { entries: { postPermalinkFormat: "id" } } }),
    ).toBe("full");
  });

  test("bumps cacheEpoch for isPublic: true plugin sections and skips it for private-only settings", async () => {
    const { api, env, authHeader } = await setupEnvWithCustomPlugin();

    const patch = (body: Record<string, unknown>) =>
      api.fetch(
        new Request("https://example.test/v1/admin/settings", {
          method: "PATCH",
          headers: { Authorization: authHeader, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        env,
      );

    // 1) Public custom plugin section must bump cacheEpoch and return non-"none" scope
    const pubRes = await patch({ sections: { publicDemo: { label: "Hello" } } });
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get("X-Rin-Cache-Scope")).toBe("full");
    const pubBody = (await pubRes.json()) as { ok: boolean; cacheEpoch: number };
    expect(pubBody.cacheEpoch).toBe(2);

    // 2) Re-submitting identical value must not bump cacheEpoch
    const sameRes = await patch({ sections: { publicDemo: { label: "Hello" } } });
    expect(sameRes.status).toBe(200);
    const sameBody = (await sameRes.json()) as { ok: boolean; cacheEpoch: number };
    expect(sameBody.cacheEpoch).toBe(2);

    // 3) Private-only plugin section must keep cacheScope "none" and skip cacheEpoch bump
    const privRes = await patch({ sections: { privateDemo: { token: "secret-1" } } });
    expect(privRes.status).toBe(200);
    expect(privRes.headers.get("X-Rin-Cache-Scope")).toBe("none");
    const privBody = (await privRes.json()) as { ok: boolean; cacheEpoch: number };
    expect(privBody.cacheEpoch).toBe(2);

    // 4) entries.postPermalinkFormat bumps cacheEpoch and returns "full"
    const entriesRes = await patch({ sections: { entries: { postPermalinkFormat: "date-slug" } } });
    expect(entriesRes.status).toBe(200);
    expect(entriesRes.headers.get("X-Rin-Cache-Scope")).toBe("full");
    const entriesBody = (await entriesRes.json()) as { ok: boolean; cacheEpoch: number };
    expect(entriesBody.cacheEpoch).toBe(3);
  });
});
