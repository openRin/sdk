import {
  BACKGROUND_JOB_STATUSES,
  type BackgroundJobStatus,
  type CacheNoticeDTO,
  type Permission,
  type RinD1Database,
  type TaskActionResponse,
  type TaskHistoryClearResponse,
  type TaskListResponse,
  type TaskRetentionResponse,
  type TaskRetentionUpdateResponse,
  type TaskSummaryResponse,
} from "@openrin/contracts";
import { getRolePermissions } from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import type { ServerPluginHost } from "../host/plugin-host.ts";
import { Router } from "../host/router.ts";
import { AppError, isD1ReadOnlyOrQuotaError } from "../infra/errors.ts";
import {
  buildJobScopeWhere,
  canAccessJob,
  cancelBackgroundJob,
  clearTerminalJobs,
  dismissFailedBackgroundJob,
  getJobById,
  getTaskRetentionPolicy,
  hasFullJobVisibility,
  listJobsPaginated,
  listSummaryJobs,
  promoteScheduledJobForRunNow,
  pruneOldJobs,
  reapStaleJobs,
  restoreScheduledJob,
  retryBackgroundJob,
  saveTaskRetentionPolicy,
  validateTaskRetentionPolicyInput,
} from "../infra/task-manager.ts";
import { enqueueTask } from "../infra/task-queue.ts";
import { requireAuth } from "../middleware/auth.ts";

function resolveUserPermissions(
  host: ServerPluginHost | undefined,
  role: string,
): readonly Permission[] {
  const authService = host?.kernel.service("auth");
  return authService ? authService.getRolePermissions(role) : getRolePermissions(role);
}

function parseStatusParam(raw: string | undefined): BackgroundJobStatus | undefined {
  if (!raw) return undefined;
  return (BACKGROUND_JOB_STATUSES as readonly string[]).includes(raw)
    ? (raw as BackgroundJobStatus)
    : undefined;
}

const REAP_COOLDOWN_MS = 60_000;
const PRUNE_COOLDOWN_MS = 10 * 60_000;
let lastReapAtMs = 0;
let lastPruneAtMs = 0;

async function maybeReapStaleJobs(
  db: D1Database,
  user: Parameters<typeof buildJobScopeWhere>[0],
  permissions: readonly string[],
): Promise<boolean> {
  if (!buildJobScopeWhere(user, permissions)) return false;
  const now = Date.now();
  const shouldReap = now - lastReapAtMs >= REAP_COOLDOWN_MS;
  const shouldPrune = now - lastPruneAtMs >= PRUNE_COOLDOWN_MS;
  if (!shouldReap && !shouldPrune) return false;
  if (shouldReap) lastReapAtMs = now;
  if (shouldPrune) lastPruneAtMs = now;
  let degraded = false;
  const onWriteDegraded = () => {
    degraded = true;
  };
  try {
    if (shouldReap) await reapStaleJobs(db, now, onWriteDegraded);
    if (shouldPrune) await pruneOldJobs(db, now, undefined, onWriteDegraded);
  } catch (err) {
    if (isD1ReadOnlyOrQuotaError(err)) {
      console.warn("[tasks] Skipping stale job maintenance while D1 cannot write:", err);
      return true;
    }
    throw err;
  }
  return degraded;
}

export function createAdminTasksRoutes(host?: ServerPluginHost) {
  const app = new Router<ServerEnv>();
  app.use("*", requireAuth);

  app.get("/summary", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    const db = c.get("rawDb");

    if (await maybeReapStaleJobs(db, user, permissions)) {
      c.header("X-Rin-Degraded", "d1-write-quota");
    }
    const { activeJobs, recentFailures } = await listSummaryJobs(db, user, permissions);

    const notices: CacheNoticeDTO[] = [];
    if (activeHost && hasFullJobVisibility(user, permissions)) {
      const origin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
      try {
        await activeHost.kernel.events.serial("admin:cache-notices", {
          db: db as unknown as RinD1Database,
          env: c.env as unknown as Record<string, unknown>,
          user,
          permissions,
          origin,
          activeJobs,
          notices,
        });
      } catch (err) {
        console.error("[tasks] admin:cache-notices hook failed:", err);
      }
    }

    const payload: TaskSummaryResponse = {
      activeJobs,
      recentFailures,
      cacheNotices: notices,
      serverTime: new Date().toISOString(),
    };
    return c.json(payload);
  });

  app.get("/", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    const db = c.get("rawDb");

    if (await maybeReapStaleJobs(db, user, permissions)) {
      c.header("X-Rin-Degraded", "d1-write-quota");
    }
    const status = parseStatusParam(c.req.query("status")?.trim());
    const rawType = c.req.query("type")?.trim();
    const type = rawType ? rawType.slice(0, 120) : undefined;
    const rawPage = Number(c.req.query("page") ?? "1");
    const page = Number.isFinite(rawPage) ? rawPage : 1;
    const rawPageSize = Number(c.req.query("pageSize") ?? "20");
    const pageSize = Number.isFinite(rawPageSize) ? rawPageSize : 20;

    const result = await listJobsPaginated(db, user, permissions, {
      status,
      type,
      page,
      pageSize,
    });
    return c.json(result satisfies TaskListResponse);
  });

  app.get("/retention", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    if (!hasFullJobVisibility(user, permissions)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }
    const policy = await getTaskRetentionPolicy(c.get("rawDb"));
    return c.json({ policy } satisfies TaskRetentionResponse);
  });

  app.put("/retention", async (c) => {
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    if (!hasFullJobVisibility(user, permissions)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw AppError.raw(
        "VALIDATION_ERROR",
        400,
        "Enable at least one rule (days: 1-365, count: 10-2000).",
      );
    }
    const valid = validateTaskRetentionPolicyInput(body);
    if (!valid) {
      throw AppError.raw(
        "VALIDATION_ERROR",
        400,
        "Enable at least one rule (days: 1-365, count: 10-2000).",
      );
    }
    const db = c.get("rawDb");
    const policy = await saveTaskRetentionPolicy(db, valid);
    const pruned = await pruneOldJobs(db, Date.now(), policy);
    return c.json({ ok: true, policy, pruned } satisfies TaskRetentionUpdateResponse);
  });

  app.get("/:id", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const id = c.req.param("id")?.trim();
    if (!id) throw AppError.raw("BAD_REQUEST", 400, "Missing task id");
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    const job = await getJobById(c.get("rawDb"), id);
    if (!job) throw AppError.raw("NOT_FOUND", 404, "Task not found");
    if (!canAccessJob(user, permissions, job)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }
    return c.json({ job });
  });

  app.post("/:id/cancel", async (c) => {
    const id = c.req.param("id")?.trim();
    if (!id) throw AppError.raw("BAD_REQUEST", 400, "Missing task id");
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    const db = c.get("rawDb");
    const existing = await getJobById(db, id);
    if (!existing) throw AppError.raw("NOT_FOUND", 404, "Task not found");
    if (!canAccessJob(user, permissions, existing)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }
    const job = await cancelBackgroundJob(db, id);
    return c.json({ ok: true, job } satisfies TaskActionResponse);
  });

  app.post("/:id/dismiss", async (c) => {
    const id = c.req.param("id")?.trim();
    if (!id) throw AppError.raw("BAD_REQUEST", 400, "Missing task id");
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    const db = c.get("rawDb");
    const existing = await getJobById(db, id);
    if (!existing) throw AppError.raw("NOT_FOUND", 404, "Task not found");
    if (!canAccessJob(user, permissions, existing)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }
    if (existing.status !== "failed") {
      return c.json({ ok: false, job: existing } satisfies TaskActionResponse, 409);
    }
    const job = await dismissFailedBackgroundJob(db, id);
    return c.json({ ok: true, job } satisfies TaskActionResponse);
  });

  app.post("/:id/retry", async (c) => {
    const id = c.req.param("id")?.trim();
    if (!id) throw AppError.raw("BAD_REQUEST", 400, "Missing task id");
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    const db = c.get("rawDb");
    const existing = await getJobById(db, id);
    if (!existing) throw AppError.raw("NOT_FOUND", 404, "Task not found");
    if (!canAccessJob(user, permissions, existing)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }
    if (existing.status !== "failed") {
      return c.json({ ok: false, job: existing } satisfies TaskActionResponse, 409);
    }
    if (!existing.retryable) {
      throw AppError.raw("BAD_REQUEST", 400, "Task is not safely retryable");
    }
    const job = await retryBackgroundJob(db, c.env, id, user.id);
    if (!job) {
      throw AppError.raw("BAD_REQUEST", 400, "Task has no retry payload");
    }
    c.header("X-Rin-Task-Queued", "1");
    return c.json({ ok: true, job } satisfies TaskActionResponse, 202);
  });

  app.post("/:id/run-now", async (c) => {
    const id = c.req.param("id")?.trim();
    if (!id) throw AppError.raw("BAD_REQUEST", 400, "Missing task id");
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    const db = c.get("rawDb");
    const existing = await getJobById(db, id);
    if (!existing) throw AppError.raw("NOT_FOUND", 404, "Task not found");
    if (!canAccessJob(user, permissions, existing)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }
    if (existing.status !== "scheduled") {
      return c.json({ ok: false, job: existing } satisfies TaskActionResponse, 409);
    }
    const promoted = await promoteScheduledJobForRunNow(db, id);
    if (!promoted) {
      return c.json({ ok: false, job: await getJobById(db, id) } satisfies TaskActionResponse, 409);
    }

    let handledByHook = false;
    try {
      if (activeHost) {
        const origin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
        const hookResult = await activeHost.kernel.events.bail("tasks:run-now", {
          db: db as unknown as RinD1Database,
          env: c.env as unknown as Record<string, unknown>,
          job: promoted.job,
          origin,
        });
        handledByHook = hookResult === true;
      }

      if (!handledByHook) {
        if (!promoted.payload) {
          await restoreScheduledJob(db, id, promoted.prevGeneration, promoted.prevRunAfter);
          throw AppError.raw("BAD_REQUEST", 400, "Scheduled task has no immediate runner payload");
        }
        await enqueueTask(c.env, {
          type: promoted.job.type,
          data: promoted.payload,
          _job: { id: promoted.job.id, generation: promoted.job.generation, managed: true },
        });
      }
    } catch (err) {
      await restoreScheduledJob(db, id, promoted.prevGeneration, promoted.prevRunAfter);
      throw err;
    }
    c.header("X-Rin-Task-Queued", "1");
    return c.json({ ok: true, job: promoted.job } satisfies TaskActionResponse, 202);
  });

  app.delete("/history", async (c) => {
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    const deleted = await clearTerminalJobs(c.get("rawDb"), user, permissions);
    return c.json({ ok: true, deleted } satisfies TaskHistoryClearResponse);
  });

  return app;
}
