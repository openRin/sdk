import {
  BACKGROUND_JOB_STATUSES,
  type BackgroundJobStatus,
  type CacheNoticeDTO,
  type Permission,
  type RinD1Database,
  type TaskActionResponse,
  type TaskHistoryClearResponse,
  type TaskListResponse,
  type TaskSummaryResponse,
} from "@openrin/contracts";
import { getRolePermissions } from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import type { ServerPluginHost } from "../host/plugin-host.ts";
import { Router } from "../host/router.ts";
import { AppError } from "../infra/errors.ts";
import {
  buildJobScopeWhere,
  canAccessJob,
  cancelBackgroundJob,
  clearTerminalJobs,
  getJobById,
  hasFullJobVisibility,
  listJobsPaginated,
  listSummaryJobs,
  promoteScheduledJobForRunNow,
  reapStaleJobs,
  restoreScheduledJob,
  retryBackgroundJob,
} from "../infra/task-manager.ts";
import { enqueueTask } from "../infra/task-queue.ts";
import { requireAuth } from "../middleware/auth.ts";
import { setCacheScope, skipD1Bookmark } from "../middleware/cache-scope.ts";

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
let lastReapAtMs = 0;

async function maybeReapStaleJobs(
  db: D1Database,
  user: Parameters<typeof buildJobScopeWhere>[0],
  permissions: readonly string[],
): Promise<void> {
  if (!buildJobScopeWhere(user, permissions)) return;
  const now = Date.now();
  if (now - lastReapAtMs < REAP_COOLDOWN_MS) return;
  lastReapAtMs = now;
  await reapStaleJobs(db, now);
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

    await maybeReapStaleJobs(db, user, permissions);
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

    await maybeReapStaleJobs(db, user, permissions);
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
    setCacheScope(c, "none");
    skipD1Bookmark(c);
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

  app.post("/:id/retry", async (c) => {
    setCacheScope(c, "none");
    skipD1Bookmark(c);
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
    if (!existing.retryable) {
      throw AppError.raw("BAD_REQUEST", 400, "Task is not safely retryable");
    }
    if (existing.status !== "failed" && existing.status !== "cancelled") {
      return c.json({ ok: false, job: existing } satisfies TaskActionResponse, 409);
    }
    const job = await retryBackgroundJob(db, c.env, id, user.id);
    if (!job) {
      throw AppError.raw("BAD_REQUEST", 400, "Task has no retry payload");
    }
    return c.json({ ok: true, job } satisfies TaskActionResponse, 202);
  });

  app.post("/:id/run-now", async (c) => {
    setCacheScope(c, "none");
    skipD1Bookmark(c);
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
    return c.json({ ok: true, job: promoted.job } satisfies TaskActionResponse, 202);
  });

  app.delete("/history", async (c) => {
    setCacheScope(c, "none");
    skipD1Bookmark(c);
    const user = c.get("user")!;
    const activeHost = c.get("pluginHost") ?? host;
    const permissions = resolveUserPermissions(activeHost, user.role);
    const deleted = await clearTerminalJobs(c.get("rawDb"), user, permissions);
    return c.json({ ok: true, deleted } satisfies TaskHistoryClearResponse);
  });

  return app;
}
