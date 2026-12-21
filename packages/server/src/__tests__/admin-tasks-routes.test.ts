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
import { cancelBackgroundJob, createBackgroundJob, finishJob } from "../infra/task-manager.ts";

registerRolePermissions({
  author: ["entries:write"],
});

function createTestD1(sqlite: Database): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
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
      for (const s of stmts) out.push(await s.all<T>());
      return out;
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
});
