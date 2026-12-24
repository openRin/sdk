import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinEnv } from "../env.ts";
import { ServerPluginHost } from "../host/plugin-host.ts";
import { Router } from "../host/router.ts";
import { isD1ReadOnlyOrQuotaError } from "../infra/errors.ts";
import {
  advanceJobProgress,
  canAccessJob,
  cancelBackgroundJob,
  createBackgroundJob,
  dismissFailedBackgroundJob,
  getJobById,
  getTaskRetentionPolicy,
  listSummaryJobs,
  pruneOldJobs,
  reapStaleJobs,
  retryBackgroundJob,
  saveTaskRetentionPolicy,
  scheduleDebouncedBackgroundJob,
  updateJobPhase,
} from "../infra/task-manager.ts";
import { createAdminTasksRoutes } from "../routes/admin-tasks.ts";
import { handleQueue } from "../runtime.ts";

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
    withSession: () => createTestD1(sqlite),
  } as unknown as D1Database;
}

function setupDb(withJobsTable = true) {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"), "utf8"),
  );
  if (withJobsTable) {
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../../db/migrations/0003_background_jobs.sql"),
        "utf8",
      ),
    );
  }
  const sent: Array<{ body: unknown; opts?: { delaySeconds?: number } }> = [];
  const queue = {
    send: async (body: unknown, opts?: { delaySeconds?: number }) => {
      sent.push({ body, opts });
    },
  };
  const db = createTestD1(sqlite);
  const env = { DB: db, TASK_QUEUE: queue } as unknown as RinEnv;
  return { sqlite, db, env, sent };
}

describe("task-manager core invariants", () => {
  test("atomic batch progress transitions to completed or failed and caps error list", async () => {
    const { db } = setupDb();
    const job = await createBackgroundJob(db, {
      type: "test:batch",
      pluginId: "test",
      title: "Batch Test",
      permission: "site:manage",
      total: 3,
    });
    expect(job).not.toBeNull();
    await advanceJobProgress(db, job!.id, "completed");
    let current = await getJobById(db, job!.id);
    expect(current?.status).toBe("running");
    expect(current?.completed).toBe(1);

    await advanceJobProgress(db, job!.id, "failed", { error: "x".repeat(400), item: "item-2" });
    await advanceJobProgress(db, job!.id, "skipped");
    current = await getJobById(db, job!.id);
    expect(current?.status).toBe("completed");
    expect(current?.failed).toBe(1);
    expect(current?.skipped).toBe(1);
    expect(current?.errors[0]?.message.length).toBeLessThanOrEqual(240);
    expect(current?.errors[0]?.item).toBe("item-2");
    expect(current?.finishedAt).not.toBeNull();
  });

  test("scheduleDebouncedBackgroundJob coalesces generation and passes delaySeconds", async () => {
    const { db, env, sent } = setupDb();
    const first = await scheduleDebouncedBackgroundJob(db, env, {
      type: "mirror:sync",
      data: { scope: "tail", entryIds: [1] },
      dedupeKey: "mirror:tail",
      delaySeconds: 20,
      meta: { entryIds: [1] },
      mergeMeta: (prev, next) => ({
        entryIds: [
          ...new Set([
            ...((prev.entryIds as number[]) ?? []),
            ...((next.entryIds as number[]) ?? []),
          ]),
        ],
      }),
    });
    const second = await scheduleDebouncedBackgroundJob(db, env, {
      type: "mirror:sync",
      data: { scope: "tail", entryIds: [2] },
      dedupeKey: "mirror:tail",
      delaySeconds: 20,
      meta: { entryIds: [2] },
      mergeMeta: (prev, next) => ({
        entryIds: [
          ...new Set([
            ...((prev.entryIds as number[]) ?? []),
            ...((next.entryIds as number[]) ?? []),
          ]),
        ],
      }),
    });

    expect(first.job?.id).toBe(second.job?.id);
    expect(second.job?.generation).toBe(2);
    expect(second.job?.meta.entryIds).toEqual([1, 2]);
    expect(sent.length).toBe(2);
    expect(sent[0]?.opts?.delaySeconds).toBe(20);
    expect(
      (sent[1]?.body as { _job?: { generation?: number } } | undefined)?._job?.generation,
    ).toBe(2);
  });

  test("scheduleDebouncedBackgroundJob resets stale progress when superseding running job", async () => {
    const { db, env } = setupDb();
    const running = await createBackgroundJob(db, {
      type: "mirror:sync",
      dedupeKey: "mirror:full",
      status: "running",
      total: 10,
      phase: "render",
    });
    await advanceJobProgress(db, running!.id, "completed");
    const rescheduled = await scheduleDebouncedBackgroundJob(db, env, {
      type: "mirror:sync",
      data: { scope: "full" },
      dedupeKey: "mirror:full",
      delaySeconds: 20,
    });
    expect(rescheduled.job?.id).toBe(running!.id);
    expect(rescheduled.job?.status).toBe("scheduled");
    expect(rescheduled.job?.total).toBe(1);
    expect(rescheduled.job?.completed).toBe(0);
    expect(rescheduled.job?.phase).toBe("");
    expect(rescheduled.job?.startedAt).toBeNull();
  });

  test("handleQueue advances managed batch job to failed on final attempt crash", async () => {
    const { db, env } = setupDb();
    const host = new ServerPluginHost(new Router(), db, []);
    host.state.queueHandlers.set("batch:boom", async () => {
      throw new Error("boom");
    });
    const job = await createBackgroundJob(db, {
      type: "batch:boom",
      total: 1,
      status: "running",
    });
    let retried = false;
    const batch = {
      queue: "test",
      messages: [
        {
          id: "boom-1",
          timestamp: new Date(),
          attempts: 3,
          body: { type: "batch:boom", data: {}, _job: { id: job!.id, managed: true } },
          ack: () => {},
          retry: () => {
            retried = true;
          },
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as MessageBatch<unknown>;
    await handleQueue(batch, env, {} as ExecutionContext, [], [], host);
    expect(retried).toBe(true);
    const after = await getJobById(db, job!.id);
    expect(after?.status).toBe("failed");
    expect(after?.failed).toBe(1);
    expect(after?.lastError).toBe("boom");
  });

  test("handleQueue skips completed job and records crash after non-terminal advance()", async () => {
    const { db, env } = setupDb();
    const host = new ServerPluginHost(new Router(), db, []);
    let completedRuns = 0;
    host.state.queueHandlers.set("batch:done", async () => {
      completedRuns += 1;
    });
    host.state.queueHandlers.set("batch:partial-boom", async (_d, qCtx) => {
      await qCtx.job?.advance("completed");
      throw new Error("second-item-failed");
    });
    const doneJob = await createBackgroundJob(db, { type: "batch:done", status: "running" });
    await advanceJobProgress(db, doneJob!.id, "completed");

    const partialJob = await createBackgroundJob(db, {
      type: "batch:partial-boom",
      total: 2,
      status: "running",
    });
    const batch = {
      queue: "test",
      messages: [
        {
          id: "d1",
          timestamp: new Date(),
          attempts: 1,
          body: { type: "batch:done", data: {}, _job: { id: doneJob!.id, managed: true } },
          ack: () => {},
          retry: () => {},
        },
        {
          id: "p1",
          timestamp: new Date(),
          attempts: 3,
          body: {
            type: "batch:partial-boom",
            data: {},
            _job: { id: partialJob!.id, managed: true },
          },
          ack: () => {},
          retry: () => {},
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as MessageBatch<unknown>;
    await handleQueue(batch, env, {} as ExecutionContext, [], [], host);
    expect(completedRuns).toBe(0);
    const partialAfter = await getJobById(db, partialJob!.id);
    expect(partialAfter?.status).toBe("completed");
    expect(partialAfter?.completed).toBe(1);
    expect(partialAfter?.failed).toBe(1);
    expect(partialAfter?.lastError).toBe("second-item-failed");
  });

  test("promoteScheduledJobForRunNow elects exactly one winner under concurrency", async () => {
    const { db } = setupDb();
    const { promoteScheduledJobForRunNow } = await import("../infra/task-manager.ts");
    const job = await createBackgroundJob(db, {
      type: "mirror:sync",
      status: "scheduled",
      retryable: true,
      retryPayload: { scope: "full" },
      runAfter: new Date(Date.now() + 20_000).toISOString(),
    });
    const [r1, r2] = await Promise.all([
      promoteScheduledJobForRunNow(db, job!.id),
      promoteScheduledJobForRunNow(db, job!.id),
    ]);
    const winners = [r1, r2].filter(Boolean);
    expect(winners.length).toBe(1);
    expect(winners[0]?.job.status).toBe("queued");
    expect(winners[0]?.prevGeneration).toBe(1);
  });

  test("missing background_jobs table degrades gracefully without throwing", async () => {
    const { db } = setupDb(false);
    const created = await createBackgroundJob(db, { type: "test:noop" });
    expect(created).toBeNull();
    expect(await getJobById(db, "missing")).toBeNull();
    expect(await reapStaleJobs(db)).toBe(0);
    expect(await pruneOldJobs(db)).toBe(0);
  });

  test("reapStaleJobs, pruneOldJobs, and admin tasks GET routes degrade gracefully when D1 cannot write", async () => {
    expect(isD1ReadOnlyOrQuotaError(new Error("D1_ERROR: daily row write limit exceeded"))).toBe(
      true,
    );
    expect(isD1ReadOnlyOrQuotaError(new Error("attempt to write a readonly database"))).toBe(true);
    expect(isD1ReadOnlyOrQuotaError(new Error("SQLITE_READONLY"))).toBe(true);
    expect(isD1ReadOnlyOrQuotaError(new Error('near "SELECT": syntax error'))).toBe(false);

    const { db } = setupDb();
    await createBackgroundJob(db, {
      type: "mirror:sync",
      permission: "site:manage",
      status: "running",
    });

    const readOnlyDb: D1Database = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        const isWrite = /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(sql);
        const wrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
          ({
            __query: sql,
            bind: (...args: unknown[]) => wrap(stmt.bind(...args)),
            first: (col?: string) => (col ? stmt.first(col) : stmt.first()),
            all: () => stmt.all(),
            run: async () => {
              if (isWrite) throw new Error("D1_ERROR: daily row write limit exceeded");
              return stmt.run();
            },
          }) as unknown as D1PreparedStatement;
        return wrap(inner);
      },
      async batch(stmts: D1PreparedStatement[]) {
        return db.batch(stmts);
      },
      async exec() {
        throw new Error("D1_ERROR: daily row write limit exceeded");
      },
    } as unknown as D1Database;

    const origWarn = console.warn;
    console.warn = () => {};
    try {
      expect(await reapStaleJobs(readOnlyDb, Date.now() + 60 * 60_000)).toBe(0);
      expect(await pruneOldJobs(readOnlyDb)).toBe(0);

      const tasksApp = createAdminTasksRoutes();
      const root = new Router<{
        Bindings: { DB: D1Database };
        Variables: Record<string, unknown>;
      }>();
      root.use("*", async (c, next) => {
        c.set("user", { id: 1, role: "admin" });
        c.set("rawDb", readOnlyDb);
        c.set("db", readOnlyDb);
        await next();
      });
      root.route("/tasks", tasksApp as never);

      const sumRes = await root.request("/tasks/summary", undefined, { DB: readOnlyDb });
      expect(sumRes.status).toBe(200);
      const sumJson = (await sumRes.json()) as { activeJobs: unknown[] };
      expect(sumJson.activeJobs).toHaveLength(1);

      const listRes = await root.request("/tasks", undefined, { DB: readOnlyDb });
      expect(listRes.status).toBe(200);
    } finally {
      console.warn = origWarn;
    }
  });

  test("reapStaleJobs marks expired running/scheduled jobs failed and retry respects retryable flag", async () => {
    const { db, env, sent } = setupDb();
    const job = await createBackgroundJob(db, {
      type: "entries:compile",
      permission: "entries:write",
      retryable: true,
      retryPayload: { entryId: 42 },
      status: "running",
    });
    const nonRetryable = await createBackgroundJob(db, {
      type: "webhook:send",
      retryable: false,
      retryPayload: { url: "https://example.com" },
      status: "running",
    });

    const future = Date.now() + 15 * 60_000;
    expect(await reapStaleJobs(db, future)).toBe(2);
    const reapedJob = await getJobById(db, job!.id);
    expect(reapedJob?.status).toBe("failed");
    expect(reapedJob?.lastError).toBe("adminTasks.errTimedOut");
    expect(await retryBackgroundJob(db, env, nonRetryable!.id)).toBeNull();

    const cancelled = await createBackgroundJob(db, {
      type: "entries:compile",
      permission: "entries:write",
      retryable: true,
      retryPayload: { entryId: 99 },
      status: "queued",
    });
    const afterCancel = await cancelBackgroundJob(db, cancelled!.id);
    expect(afterCancel?.status).toBe("cancelled");
    expect(afterCancel?.retryable).toBe(false);
    expect(afterCancel?.lastError).toBe("adminTasks.errCancelledByUser");
    expect(await retryBackgroundJob(db, env, cancelled!.id)).toBeNull();

    const oldActive = await createBackgroundJob(db, {
      type: "mirror:sync",
      dedupeKey: "mirror:supersede-test",
      retryable: true,
      retryPayload: { scope: "full" },
      status: "queued",
    });
    await createBackgroundJob(db, {
      type: "mirror:sync",
      dedupeKey: "mirror:supersede-test",
      retryable: true,
      retryPayload: { scope: "full" },
      status: "queued",
      supersedeActive: true,
    });
    const superseded = await getJobById(db, oldActive!.id);
    expect(superseded?.status).toBe("cancelled");
    expect(superseded?.retryable).toBe(false);
    expect(superseded?.lastError).toBe("adminTasks.errSuperseded");
    expect(await retryBackgroundJob(db, env, oldActive!.id)).toBeNull();

    const retried = await retryBackgroundJob(db, env, job!.id, 7);
    expect(retried).not.toBeNull();
    expect(retried?.createdBy).toBe(7);
    expect(sent.length).toBe(1);
  });

  test("canAccessJob enforces RBAC permission boundaries", () => {
    const admin = {
      id: 1,
      username: "a",
      displayName: "A",
      email: null,
      avatarUrl: null,
      role: "admin" as const,
      status: "active" as const,
      createdAt: "",
    };
    const author = { ...admin, id: 2, role: "author" as const };
    const otherAuthor = { ...admin, id: 3, role: "author" as const };
    expect(
      canAccessJob(admin, ["site:manage"], { permission: "entries:write", createdBy: 2 }),
    ).toBe(true);
    expect(
      canAccessJob(author, ["entries:write"], { permission: "entries:write", createdBy: 2 }),
    ).toBe(true);
    expect(
      canAccessJob(author, ["entries:write"], { permission: "entries:write", createdBy: null }),
    ).toBe(true);
    expect(
      canAccessJob(otherAuthor, ["entries:write"], { permission: "entries:write", createdBy: 2 }),
    ).toBe(false);
    expect(
      canAccessJob(author, ["entries:write"], { permission: "site:manage", createdBy: 2 }),
    ).toBe(false);
    expect(
      canAccessJob(null, ["site:manage"], { permission: "site:manage", createdBy: null }),
    ).toBe(false);
  });

  test("handleQueue skips cancelled/stale generations and propagates cacheScopes", async () => {
    const { db, env } = setupDb();
    const host = new ServerPluginHost(new Router(), db, []);
    const executed: string[] = [];
    host.state.queueHandlers.set("plugin:sync", async (data, qCtx) => {
      executed.push(String(data.id ?? "none"));
      await (qCtx.db as unknown as D1Database)
        .prepare(
          "INSERT INTO plugin_kv (plugin_id, key, value_json) VALUES (?, ?, ?) ON CONFLICT(plugin_id, key) DO UPDATE SET value_json = excluded.value_json",
        )
        .bind("friend-circle", "last", JSON.stringify({ id: data.id }))
        .run();
      await qCtx.job?.advance("completed");
    });
    host.state.queueTaskMeta.set("plugin:sync", {
      pluginId: "friend-circle",
      permission: "site:manage",
    });

    const cancelledJob = await createBackgroundJob(db, {
      type: "plugin:sync",
      dedupeKey: "fc:1",
      status: "scheduled",
    });
    await cancelBackgroundJob(db, cancelledJob!.id);

    const staleJob = await createBackgroundJob(db, {
      type: "plugin:sync",
      dedupeKey: "fc:2",
      status: "scheduled",
    });
    await scheduleDebouncedBackgroundJob(db, env, {
      type: "plugin:sync",
      data: { id: "fresh" },
      dedupeKey: "fc:2",
      delaySeconds: 10,
    });

    let acks = 0;
    const batch = {
      queue: "test",
      messages: [
        {
          id: "m1",
          timestamp: new Date(),
          attempts: 1,
          body: { type: "plugin:sync", data: { id: "cancelled" }, _job: { id: cancelledJob!.id } },
          ack: () => {
            acks += 1;
          },
          retry: () => {},
        },
        {
          id: "m2",
          timestamp: new Date(),
          attempts: 1,
          body: {
            type: "plugin:sync",
            data: { id: "stale" },
            _job: { id: staleJob!.id, generation: 1 },
          },
          ack: () => {
            acks += 1;
          },
          retry: () => {},
        },
        {
          id: "m3",
          timestamp: new Date(),
          attempts: 1,
          body: { type: "plugin:sync", data: { id: "auto" } },
          ack: () => {
            acks += 1;
          },
          retry: () => {},
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as MessageBatch<unknown>;

    const result = await handleQueue(batch, env, {} as ExecutionContext, [], [], host);
    expect(acks).toBe(3);
    expect(executed).toEqual(["auto"]);
    expect(result.invalidated).toBe(true);
    expect(result.mutatedTags).toContain("kv:friend-circle:last");
  });

  test("updateJobPhase updates phase, meta_json, and optional total in a single write", async () => {
    const { db } = setupDb();
    const job = await createBackgroundJob(db, {
      type: "mirror:sync",
      dedupeKey: "mirror:phase-total",
      status: "running",
      total: 1,
    });
    expect(job).not.toBeNull();
    await updateJobPhase(db, job!.id, "full", { scope: "full" }, 79);
    const updated = await getJobById(db, job!.id);
    expect(updated?.phase).toBe("full");
    expect(updated?.total).toBe(79);
    expect(updated?.meta).toEqual({ scope: "full" });
  });

  test("scheduleDebouncedBackgroundJob retries with generation CAS when concurrent writers race", async () => {
    const { db, env } = setupDb();
    await scheduleDebouncedBackgroundJob(db, env, {
      type: "mirror:sync",
      data: { paths: ["/a"] },
      dedupeKey: "mirror:cas",
      delaySeconds: 10,
      meta: { paths: ["/a"] },
    });

    const origPrepare = db.prepare.bind(db);
    let injectedRace = false;
    const racingDb = {
      prepare: (sql: string) => {
        const stmt = origPrepare(sql);
        if (sql.includes("AND CAST(generation AS INTEGER) = ?")) {
          const origBind = stmt.bind.bind(stmt);
          return {
            ...stmt,
            bind: (...args: unknown[]) => {
              const bound = origBind(...args);
              return {
                ...bound,
                first: async <T = unknown>() => {
                  if (!injectedRace) {
                    injectedRace = true;
                    // Simulate another writer advancing generation and adding /b right before our UPDATE
                    await origPrepare(
                      "UPDATE background_jobs SET generation = CAST(generation AS INTEGER) + 1, meta_json = ? WHERE dedupe_key = ?",
                    )
                      .bind(JSON.stringify({ paths: ["/a", "/b"] }), "mirror:cas")
                      .run();
                  }
                  return bound.first<T>();
                },
              };
            },
          };
        }
        return stmt;
      },
      batch: (stmts: D1PreparedStatement[]) => db.batch(stmts),
    } as unknown as D1Database;

    const res = await scheduleDebouncedBackgroundJob(racingDb, env, {
      type: "mirror:sync",
      data: { paths: ["/c"] },
      dedupeKey: "mirror:cas",
      delaySeconds: 10,
      meta: { paths: ["/c"] },
      mergeMeta: (existing, incoming) => {
        const a = Array.isArray(existing.paths) ? (existing.paths as string[]) : [];
        const b = Array.isArray(incoming.paths) ? (incoming.paths as string[]) : [];
        return { paths: [...new Set([...a, ...b])] };
      },
    });
    expect(injectedRace).toBe(true);
    expect(res.job?.meta.paths).toEqual(["/a", "/b", "/c"]);
    expect(res.job?.generation).toBe(3);
  });

  test("pruneOldJobs honors age-only, count-only, and persisted retention policies", async () => {
    const { db, sqlite } = setupDb();
    const nowMs = Date.parse("2026-12-23T12:00:00.000Z");
    const insertJob = (id: string, status: string, ageDays: number) => {
      const ts = new Date(nowMs - ageDays * 86_400_000).toISOString();
      sqlite
        .prepare(
          "INSERT INTO background_jobs (id, type, plugin_id, title, status, phase, permission, created_at, updated_at, finished_at) VALUES (?, 't', 'core', 't', ?, '', 'site:manage', ?, ?, ?)",
        )
        .run(id, status, ts, ts, status === "running" ? null : ts);
    };

    for (let i = 0; i < 12; i += 1) {
      insertJob(`c-${i}`, "completed", i < 4 ? 10 : 1);
    }
    insertJob("active-old", "running", 30);

    // Age-only (maxAgeDays=5, maxCount=0): deletes 4 old completed jobs, keeps active-old & 8 recent.
    expect(await pruneOldJobs(db, nowMs, { maxAgeDays: 5, maxCount: 0 })).toBe(4);
    expect(await getJobById(db, "active-old")).not.toBeNull();
    expect(
      (sqlite.prepare("SELECT COUNT(*) AS cnt FROM background_jobs").get() as { cnt: number }).cnt,
    ).toBe(9);

    // Persist count-only policy (maxAgeDays=0, maxCount=10) via site_settings, add 5 more recent jobs.
    await saveTaskRetentionPolicy(db, { maxAgeDays: 0, maxCount: 10 });
    expect(await getTaskRetentionPolicy(db)).toEqual({ maxAgeDays: 0, maxCount: 10 });
    for (let i = 0; i < 5; i += 1) {
      insertJob(`new-${i}`, "completed", 0.1 * i);
    }
    // 14 total rows (1 active older than all + 13 completed) -> top 10 newest are all completed,
    // so the 3 remaining oldest completed rows are deleted while active-old is preserved.
    expect(await pruneOldJobs(db, nowMs)).toBe(3);
    expect(await getJobById(db, "active-old")).not.toBeNull();
    expect(
      (sqlite.prepare("SELECT COUNT(*) AS cnt FROM background_jobs").get() as { cnt: number }).cnt,
    ).toBe(11);
  });

  test("dismissFailedBackgroundJob marks retryable=0, sets dismissedAt, and hides from recentFailures", async () => {
    const { db } = setupDb();
    const job = await createBackgroundJob(db, {
      type: "mirror:sync",
      permission: "site:manage",
      retryable: true,
      retryPayload: { scope: "full" },
      status: "running",
    });
    const failed = await db
      .prepare(
        "UPDATE background_jobs SET status = 'failed', finished_at = ?, updated_at = ? WHERE id = ?",
      )
      .bind(new Date().toISOString(), new Date().toISOString(), job!.id)
      .run();
    expect(failed.meta.changes).toBe(1);

    const before = await listSummaryJobs(db, { id: 1, role: "admin" } as never, ["site:manage"]);
    expect(before.recentFailures.some((j) => j.id === job!.id)).toBe(true);

    const dismissed = await dismissFailedBackgroundJob(db, job!.id);
    expect(dismissed?.retryable).toBe(false);
    expect(typeof dismissed?.meta.dismissedAt).toBe("string");

    const after = await listSummaryJobs(db, { id: 1, role: "admin" } as never, ["site:manage"]);
    expect(after.recentFailures.some((j) => j.id === job!.id)).toBe(false);
  });

  test("reapStaleJobs and pruneOldJobs execute 0 D1 writes when idle or overflow is active-only", async () => {
    const { db, sqlite } = setupDb();
    let writes = 0;
    const countingDb: D1Database = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        const isWrite = /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(sql);
        const wrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
          ({
            __query: sql,
            bind: (...args: unknown[]) => wrap(stmt.bind(...args)),
            first: (col?: string) => (col ? stmt.first(col) : stmt.first()),
            all: () => stmt.all(),
            run: async () => {
              if (isWrite) writes += 1;
              return stmt.run();
            },
          }) as unknown as D1PreparedStatement;
        return wrap(inner);
      },
      batch: async (stmts: D1PreparedStatement[]) => {
        for (const s of stmts) {
          const q = (s as unknown as { __query?: string }).__query ?? "";
          if (/^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(q)) {
            writes += 1;
          }
        }
        return db.batch(stmts);
      },
    } as unknown as D1Database;

    const nowMs = Date.parse("2026-12-24T00:00:00.000Z");
    const recentIso = new Date(nowMs - 60_000).toISOString();
    sqlite
      .prepare(
        "INSERT INTO background_jobs (id, type, plugin_id, title, status, phase, permission, created_at, updated_at) VALUES ('active-1', 't', 'core', 't', 'running', '', 'site:manage', ?, ?)",
      )
      .run(recentIso, recentIso);
    sqlite
      .prepare(
        "INSERT INTO background_jobs (id, type, plugin_id, title, status, phase, permission, created_at, updated_at) VALUES ('active-2', 't', 'core', 't', 'running', '', 'site:manage', ?, ?)",
      )
      .run(new Date(nowMs - 120_000).toISOString(), recentIso);

    expect(await reapStaleJobs(countingDb, nowMs)).toBe(0);
    expect(await pruneOldJobs(countingDb, nowMs, { maxAgeDays: 7, maxCount: 1 })).toBe(0);
    expect(writes).toBe(0);
  });

  test("dismissFailedBackgroundJob skips redundant UPDATE and preserves dismissedAt on >16KiB meta overflow", async () => {
    const { db, sqlite } = setupDb();
    let updates = 0;
    const countingDb: D1Database = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        const isUpdate = /^\s*UPDATE\b/i.test(sql);
        const wrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
          ({
            __query: sql,
            bind: (...args: unknown[]) => wrap(stmt.bind(...args)),
            first: (col?: string) => (col ? stmt.first(col) : stmt.first()),
            all: () => stmt.all(),
            run: async () => {
              if (isUpdate) updates += 1;
              return stmt.run();
            },
          }) as unknown as D1PreparedStatement;
        return wrap(inner);
      },
      batch: (stmts: D1PreparedStatement[]) => db.batch(stmts),
    } as unknown as D1Database;

    const nowIso = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO background_jobs (id, type, plugin_id, title, status, phase, permission, retryable, meta_json, created_at, updated_at, finished_at) VALUES ('big-fail', 't', 'core', 't', 'failed', '', 'site:manage', 1, ?, ?, ?, ?)",
      )
      .run(JSON.stringify({ blob: "x".repeat(20_000) }), nowIso, nowIso, nowIso);

    const first = await dismissFailedBackgroundJob(countingDb, "big-fail");
    expect(updates).toBe(1);
    expect(first?.retryable).toBe(false);
    expect(typeof first?.meta.dismissedAt).toBe("string");
    expect(first?.meta.blob).toBeUndefined();

    // Second dismiss on already-dismissed non-retryable job skips UPDATE completely
    const second = await dismissFailedBackgroundJob(countingDb, "big-fail");
    expect(updates).toBe(1);
    expect(second?.meta.dismissedAt).toBe(first?.meta.dismissedAt);
  });

  test("admin tasks GET /summary sets X-Rin-Degraded when D1 cannot write during reap", async () => {
    const { db } = setupDb();
    await createBackgroundJob(db, {
      type: "mirror:sync",
      permission: "site:manage",
      status: "running",
      runAfter: null,
    });
    // Force job to be stale so pre-check matches and triggers UPDATE
    await db.prepare("UPDATE background_jobs SET updated_at = '2020-01-01T00:00:00.000Z'").run();

    const readOnlyDb: D1Database = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        const isWrite = /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(sql);
        const wrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
          ({
            __query: sql,
            bind: (...args: unknown[]) => wrap(stmt.bind(...args)),
            first: (col?: string) => (col ? stmt.first(col) : stmt.first()),
            all: () => stmt.all(),
            run: async () => {
              if (isWrite) throw new Error("SQLITE_READONLY: attempt to write a readonly database");
              return stmt.run();
            },
          }) as unknown as D1PreparedStatement;
        return wrap(inner);
      },
      batch: (stmts: D1PreparedStatement[]) => db.batch(stmts),
    } as unknown as D1Database;

    const tasksApp = createAdminTasksRoutes();
    const root = new Router<{
      Bindings: { DB: D1Database };
      Variables: Record<string, unknown>;
    }>();
    root.use("*", async (c, next) => {
      c.set("user", { id: 1, role: "admin" });
      c.set("rawDb", readOnlyDb);
      c.set("db", readOnlyDb);
      await next();
    });
    root.route("/tasks", tasksApp as never);

    const origWarn = console.warn;
    const origNow = Date.now;
    console.warn = () => {};
    Date.now = () => origNow() + 120_000;
    try {
      const res = await root.request("/tasks/summary", undefined, { DB: readOnlyDb });
      expect(res.status).toBe(200);
      expect(res.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
    } finally {
      Date.now = origNow;
      console.warn = origWarn;
    }
  });
});
