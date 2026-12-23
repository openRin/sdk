import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TaskListResponse, TaskSummaryResponse } from "@openrin/contracts";
import { registerRolePermissions } from "@openrin/core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import { IGNORED_SETTING_KEYS } from "../infra/input-provenance-write.ts";
import { cancelBackgroundJob, createBackgroundJob, finishJob } from "../infra/task-manager.ts";

registerRolePermissions({
  author: ["entries:write"],
});

function createTestD1(sqlite: Database): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      __query: query,
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() =>
        (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null,
      run: async () => {
        const res = sqlite.prepare(query).run(...(bound as SQLQueryBindings[]));
        return { success: true, results: [], meta: { changes: res.changes } };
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
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      const out = [];
      for (const s of stmts) {
        const q = (s as unknown as { __query?: string }).__query ?? "";
        out.push(/^\s*(SELECT|WITH)\b/i.test(q) ? await s.all<T>() : await s.run());
      }
      return out as unknown as D1Result<T>[];
    },
    exec: async (query: string) => {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
    withSession: () =>
      Object.assign(createTestD1(sqlite), {
        getBookmark: () => "bm-tasks-1",
      }),
  } as unknown as D1Database;
}

async function setupApiEnv() {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0003_background_jobs.sql"),
      "utf8",
    ),
  );

  const adminPat = "rin_pat_admin_tasks_test";
  const authorPat = "rin_pat_author_tasks_test";
  const adminHash = await sha256Hex(adminPat);
  const authorHash = await sha256Hex(authorPat);

  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, role, status) VALUES (1, 'admin', 'Admin', 'admin', 'active'), (2, 'author', 'Author', 'author', 'active')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO api_tokens (user_id, name, token_hash, prefix) VALUES (1, 'a', ?, 'rin_pat_a'), (2, 'b', ?, 'rin_pat_b')",
    )
    .run(adminHash, authorHash);

  const sent: unknown[] = [];
  const runNowEvents: string[] = [];
  const db = createTestD1(sqlite);
  const env = {
    DB: db,
    SITE_ORIGIN: "https://example.com",
    TASK_QUEUE: {
      send: async (body: unknown) => {
        sent.push(body);
      },
    },
  } as unknown as RinEnv;

  const plugin = defineServerPlugin({
    id: "mock-cache",
    defaultEnabled: true,
    apply(ctx) {
      ctx.on("admin:cache-notices", ({ notices }) => {
        notices.push({
          id: "mock-notice",
          pluginId: "mock-cache",
          tone: "warning",
          title: "Cache initializing",
          description: "Pages may 404 briefly.",
        });
      });
      ctx.on("tasks:run-now", ({ job }) => {
        runNowEvents.push(job.id);
        return true;
      });
    },
  });

  const app = createApiApp({
    plugins: [
      {
        id: "mock-cache",
        defaultEnabled: true,
        manifest: {
          id: "mock-cache",
          name: "Mock",
          description: "Mock",
          defaultEnabled: true,
          slots: [],
        },
        load: () => plugin,
      },
    ],
  });

  return { app, db, env, adminPat, authorPat, sent, runNowEvents };
}

describe("admin tasks API routes", () => {
  test("enforces RBAC scoping across summary, list, detail, cancel, and run-now", async () => {
    const { app, db, env, adminPat, authorPat, runNowEvents } = await setupApiEnv();

    const adminJob = await createBackgroundJob(db, {
      type: "mirror:sync",
      permission: "site:manage",
      status: "scheduled",
      runAfter: new Date(Date.now() + 20_000).toISOString(),
    });
    const authorJob = await createBackgroundJob(db, {
      type: "entries:compile",
      permission: "entries:write",
      status: "running",
    });

    const unauth = await app.fetch(new Request("https://example.com/v1/admin/tasks/summary"), env);
    expect(unauth.status).toBe(401);

    const authorSummaryRes = await app.fetch(
      new Request("https://example.com/v1/admin/tasks/summary", {
        headers: { Authorization: `Bearer ${authorPat}` },
      }),
      env,
    );
    expect(authorSummaryRes.status).toBe(200);
    const authorSummary = (await authorSummaryRes.json()) as TaskSummaryResponse;
    expect(authorSummary.activeJobs.map((j) => j.id)).toEqual([authorJob!.id]);
    expect(authorSummary.cacheNotices).toEqual([]);

    const authorIdor = await app.fetch(
      new Request(`https://example.com/v1/admin/tasks/${adminJob!.id}`, {
        headers: { Authorization: `Bearer ${authorPat}` },
      }),
      env,
    );
    expect(authorIdor.status).toBe(403);

    const authorCancelAdmin = await app.fetch(
      new Request(`https://example.com/v1/admin/tasks/${adminJob!.id}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${authorPat}` },
      }),
      env,
    );
    expect(authorCancelAdmin.status).toBe(403);

    const adminListRes = await app.fetch(
      new Request("https://example.com/v1/admin/tasks?page=1&pageSize=10", {
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(adminListRes.status).toBe(200);
    const adminList = (await adminListRes.json()) as TaskListResponse;
    expect(adminList.total).toBe(2);

    const adminSummaryRes = await app.fetch(
      new Request("https://example.com/v1/admin/tasks/summary", {
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    const adminSummary = (await adminSummaryRes.json()) as TaskSummaryResponse;
    expect(adminSummary.cacheNotices.length).toBe(1);

    const runNowRes = await app.fetch(
      new Request(`https://example.com/v1/admin/tasks/${adminJob!.id}/run-now`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(runNowRes.status).toBe(202);
    expect(runNowRes.headers.get("X-Rin-Task-Queued")).toBe("1");
    expect(runNowRes.headers.get("X-Rin-Skip-D1-Bookmark")).toBeNull();
    expect(runNowRes.headers.get("Set-Cookie")).toContain("rin_d1_bm=bm-tasks-1");
    expect(runNowEvents).toEqual([adminJob!.id]);

    const cancelledJob = await createBackgroundJob(db, {
      type: "mirror:sync",
      permission: "site:manage",
      retryable: true,
      retryPayload: { scope: "full" },
      status: "queued",
    });
    await cancelBackgroundJob(db, cancelledJob!.id);
    const retryCancelledRes = await app.fetch(
      new Request(`https://example.com/v1/admin/tasks/${cancelledJob!.id}/retry`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(retryCancelledRes.status).toBe(409);

    const failedJob = await createBackgroundJob(db, {
      type: "mirror:sync",
      permission: "site:manage",
      retryable: true,
      retryPayload: { scope: "full" },
      status: "running",
    });
    await finishJob(db, failedJob!.id, "failed", { error: "boom" });
    const retryFailedRes = await app.fetch(
      new Request(`https://example.com/v1/admin/tasks/${failedJob!.id}/retry`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(retryFailedRes.status).toBe(202);
    expect(retryFailedRes.headers.get("X-Rin-Task-Queued")).toBe("1");
  });

  test("POST /:id/dismiss disables retry, hides from summary recentFailures, and checks RBAC/status", async () => {
    const { app, env, db, adminPat, authorPat } = await setupApiEnv();

    const activeJob = await createBackgroundJob(db, {
      type: "mirror:sync",
      permission: "site:manage",
      status: "running",
    });
    const dismissActiveRes = await app.fetch(
      new Request(`https://example.com/v1/admin/tasks/${activeJob!.id}/dismiss`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(dismissActiveRes.status).toBe(409);

    const failedJob = await createBackgroundJob(db, {
      type: "mirror:sync",
      permission: "site:manage",
      retryable: true,
      retryPayload: { scope: "full" },
      status: "running",
    });
    await finishJob(db, failedJob!.id, "failed", { error: "boom" });

    const forbiddenRes = await app.fetch(
      new Request(`https://example.com/v1/admin/tasks/${failedJob!.id}/dismiss`, {
        method: "POST",
        headers: { Authorization: `Bearer ${authorPat}` },
      }),
      env,
    );
    expect(forbiddenRes.status).toBe(403);

    const dismissRes = await app.fetch(
      new Request(`https://example.com/v1/admin/tasks/${failedJob!.id}/dismiss`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(dismissRes.status).toBe(200);
    const dismissJson = (await dismissRes.json()) as {
      ok: boolean;
      job: { retryable: boolean; meta: Record<string, unknown> };
    };
    expect(dismissJson.ok).toBe(true);
    expect(dismissJson.job.retryable).toBe(false);
    expect(typeof dismissJson.job.meta.dismissedAt).toBe("string");

    const retryAfterDismiss = await app.fetch(
      new Request(`https://example.com/v1/admin/tasks/${failedJob!.id}/retry`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(retryAfterDismiss.status).toBe(400);

    const summaryRes = await app.fetch(
      new Request("https://example.com/v1/admin/tasks/summary", {
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    const summaryJson = (await summaryRes.json()) as TaskSummaryResponse;
    expect(summaryJson.recentFailures.some((j) => j.id === failedJob!.id)).toBe(false);
  });

  test("GET/PUT /retention enforces admin RBAC, validates bounds, ignores provenance, and prunes immediately", async () => {
    expect(IGNORED_SETTING_KEYS.has("tasks.retention")).toBe(true);
    const { app, env, db, adminPat, authorPat } = await setupApiEnv();

    const forbiddenGet = await app.fetch(
      new Request("https://example.com/v1/admin/tasks/retention", {
        headers: { Authorization: `Bearer ${authorPat}` },
      }),
      env,
    );
    expect(forbiddenGet.status).toBe(403);

    const defaultGet = await app.fetch(
      new Request("https://example.com/v1/admin/tasks/retention", {
        headers: { Authorization: `Bearer ${adminPat}` },
      }),
      env,
    );
    expect(defaultGet.status).toBe(200);
    expect(
      (await defaultGet.json()) as { policy: { maxAgeDays: number; maxCount: number } },
    ).toEqual({
      policy: { maxAgeDays: 7, maxCount: 200 },
    });

    for (const bad of [
      { maxAgeDays: 0, maxCount: 0 },
      { maxAgeDays: 366, maxCount: 100 },
      { maxAgeDays: 7, maxCount: 5 },
      { maxAgeDays: 7, maxCount: 2001 },
    ]) {
      const badRes = await app.fetch(
        new Request("https://example.com/v1/admin/tasks/retention", {
          method: "PUT",
          headers: { Authorization: `Bearer ${adminPat}`, "content-type": "application/json" },
          body: JSON.stringify(bad),
        }),
        env,
      );
      expect(badRes.status).toBe(400);
    }

    const oldIso = new Date(Date.now() - 3 * 86_400_000).toISOString();
    await db
      .prepare(
        "INSERT INTO background_jobs (id, type, plugin_id, title, status, phase, permission, created_at, updated_at, finished_at) VALUES (?, 't', 'core', 't', 'completed', '', 'site:manage', ?, ?, ?)",
      )
      .bind("old-job-1", oldIso, oldIso, oldIso)
      .run();

    const putRes = await app.fetch(
      new Request("https://example.com/v1/admin/tasks/retention", {
        method: "PUT",
        headers: { Authorization: `Bearer ${adminPat}`, "content-type": "application/json" },
        body: JSON.stringify({ maxAgeDays: 1, maxCount: 0 }),
      }),
      env,
    );
    expect(putRes.status).toBe(200);
    expect(await putRes.json()).toEqual({
      ok: true,
      policy: { maxAgeDays: 1, maxCount: 0 },
      pruned: 1,
    });
  });
});
