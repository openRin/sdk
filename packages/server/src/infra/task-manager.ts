import type { BackgroundJobDTO, TaskRetentionPolicy } from "@openrin/contracts";
import type {
  ScheduleDebouncedJobSpec,
  StartBackgroundJobSpec,
} from "@openrin/plugin-kernel/server";
import type { RinEnv } from "../env.ts";
import { isD1ReadOnlyOrQuotaError } from "./errors.ts";
import { finishJob } from "./task-manager-progress.ts";
import {
  findActiveJobByDedupeKey,
  getJobById,
  getRawJobById,
  getTaskRetentionPolicy,
  handleMissingJobsTable,
  MAX_META_BYTES,
  mapJobRow,
  normalizeTaskRetentionPolicy,
  parseJobMeta,
  STALE_RUNNING_JOB_MS,
  STALE_SCHEDULED_GRACE_MS,
  safeSerializeBoundedJson,
  safeSerializeMeta,
  safeSerializeRetryPayload,
} from "./task-manager-queries.ts";
import { enqueueTask } from "./task-queue.ts";
import { safeJsonParse } from "./utils.ts";

export {
  advanceJobProgress,
  createQueueTaskJobHandle,
  finishJob,
  markJobRunning,
  updateJobPhase,
  updateJobTotal,
} from "./task-manager-progress.ts";
export {
  buildJobScopeWhere,
  canAccessJob,
  clearTerminalJobs,
  findActiveJobByDedupeKey,
  getJobById,
  getTaskRetentionPolicy,
  hasFullJobVisibility,
  listJobsPaginated,
  listSummaryJobs,
  normalizeTaskRetentionPolicy,
  saveTaskRetentionPolicy,
  validateTaskRetentionPolicyInput,
} from "./task-manager-queries.ts";

function isUniqueDedupeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed.*dedupe_key/i.test(msg);
}

export async function reapStaleJobs(
  db: D1Database,
  nowMs = Date.now(),
  onWriteDegraded?: () => void,
): Promise<number> {
  const nowIso = new Date(nowMs).toISOString();
  const runningCutoff = new Date(nowMs - STALE_RUNNING_JOB_MS).toISOString();
  const scheduledCutoff = new Date(nowMs - STALE_SCHEDULED_GRACE_MS).toISOString();
  try {
    const candidate = await db
      .prepare(
        "SELECT 1 AS hit FROM background_jobs " +
          "WHERE (status IN ('running', 'queued') AND updated_at < ?) " +
          "OR (status = 'scheduled' AND run_after IS NOT NULL AND run_after < ?) LIMIT 1",
      )
      .bind(runningCutoff, scheduledCutoff)
      .first<{ hit?: number }>();
    if (!candidate) return 0;
    const res = await db
      .prepare(
        "UPDATE background_jobs SET status = 'failed', finished_at = ?, updated_at = ?, " +
          "last_error = COALESCE(last_error, 'adminTasks.errTimedOut') " +
          "WHERE (status IN ('running', 'queued') AND updated_at < ?) " +
          "OR (status = 'scheduled' AND run_after IS NOT NULL AND run_after < ?)",
      )
      .bind(nowIso, nowIso, runningCutoff, scheduledCutoff)
      .run();
    return Number(res.meta?.changes ?? 0);
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return 0;
    if (isD1ReadOnlyOrQuotaError(err)) {
      console.warn("[task-manager] Skipping stale job reap while D1 cannot write:", err);
      onWriteDegraded?.();
      return 0;
    }
    throw err;
  }
}

export async function pruneOldJobs(
  db: D1Database,
  nowMs = Date.now(),
  policy?: TaskRetentionPolicy,
  onWriteDegraded?: () => void,
): Promise<number> {
  try {
    const effective = policy
      ? normalizeTaskRetentionPolicy(policy)
      : await getTaskRetentionPolicy(db);
    const stmts: D1PreparedStatement[] = [];
    if (effective.maxAgeDays > 0) {
      const cutoffIso = new Date(nowMs - effective.maxAgeDays * 86_400_000).toISOString();
      const hasExpired = await db
        .prepare(
          "SELECT 1 AS hit FROM background_jobs WHERE status IN ('completed', 'failed', 'cancelled') AND created_at < ? LIMIT 1",
        )
        .bind(cutoffIso)
        .first<{ hit?: number }>();
      if (hasExpired) {
        stmts.push(
          db
            .prepare(
              "DELETE FROM background_jobs WHERE status IN ('completed', 'failed', 'cancelled') AND created_at < ?",
            )
            .bind(cutoffIso),
        );
      }
    }
    if (effective.maxCount > 0) {
      const hasOverflow = await db
        .prepare("SELECT 1 AS hit FROM background_jobs ORDER BY created_at DESC LIMIT 1 OFFSET ?")
        .bind(effective.maxCount)
        .first<{ hit?: number }>();
      if (hasOverflow) {
        const hasPrunableOverflow = await db
          .prepare(
            "SELECT 1 AS hit FROM background_jobs WHERE status IN ('completed', 'failed', 'cancelled') " +
              "AND id NOT IN (SELECT id FROM background_jobs ORDER BY created_at DESC LIMIT ?) LIMIT 1",
          )
          .bind(effective.maxCount)
          .first<{ hit?: number }>();
        if (hasPrunableOverflow) {
          stmts.push(
            db
              .prepare(
                "DELETE FROM background_jobs WHERE status IN ('completed', 'failed', 'cancelled') " +
                  "AND id NOT IN (SELECT id FROM background_jobs ORDER BY created_at DESC LIMIT ?)",
              )
              .bind(effective.maxCount),
          );
        }
      }
    }
    if (stmts.length === 0) return 0;
    const results = stmts.length === 1 ? [await stmts[0]!.run()] : await db.batch(stmts);
    return results.reduce((sum, res) => sum + Number(res?.meta?.changes ?? 0), 0);
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return 0;
    if (isD1ReadOnlyOrQuotaError(err)) {
      console.warn("[task-manager] Skipping old job prune while D1 cannot write:", err);
      onWriteDegraded?.();
      return 0;
    }
    throw err;
  }
}

export async function dismissFailedBackgroundJob(
  db: D1Database,
  jobId: string,
): Promise<BackgroundJobDTO | null> {
  const raw = await getRawJobById(db, jobId);
  if (!raw) return null;
  if (raw.status !== "failed") return mapJobRow(raw);
  const meta = parseJobMeta(raw.meta_json);
  const existingDismissedAt =
    typeof meta.dismissedAt === "string" && meta.dismissedAt.trim() ? meta.dismissedAt : null;
  if (existingDismissedAt && !raw.retryable) {
    return mapJobRow(raw);
  }
  const nowIso = new Date().toISOString();
  const dismissedAt = existingDismissedAt ?? nowIso;
  const serializedMeta = safeSerializeBoundedJson({ ...meta, dismissedAt }, MAX_META_BYTES);
  const nextMeta = serializedMeta ?? JSON.stringify({ dismissedAt });
  try {
    await db
      .prepare(
        "UPDATE background_jobs SET retryable = 0, meta_json = ?, updated_at = ? " +
          "WHERE id = ? AND status = 'failed'",
      )
      .bind(nextMeta, nowIso, jobId)
      .run();
    return getJobById(db, jobId);
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return null;
    throw err;
  }
}

export async function createBackgroundJob(
  db: D1Database,
  spec: StartBackgroundJobSpec,
): Promise<BackgroundJobDTO | null> {
  const id = spec.id?.trim() || crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const status = spec.status ?? "queued";
  const rawTotal = Number(spec.total ?? 1);
  const total = Number.isFinite(rawTotal) ? Math.max(1, Math.trunc(rawTotal)) : 1;
  const retryPayloadJson = spec.retryable ? safeSerializeRetryPayload(spec.retryPayload) : null;
  const retryableFlag = spec.retryable && retryPayloadJson !== null ? 1 : 0;
  const dedupeKey = spec.dedupeKey?.trim() || null;

  const insertStmt = db
    .prepare(
      "INSERT INTO background_jobs (id, type, plugin_id, title, status, phase, permission, created_by, " +
        "dedupe_key, generation, total, completed, skipped, failed, retryable, retry_payload_json, " +
        "meta_json, errors_json, last_error, cache_scope, run_after, started_at, finished_at, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0, 0, 0, ?, ?, ?, '[]', NULL, ?, ?, ?, NULL, ?, ?)",
    )
    .bind(
      id,
      spec.type,
      spec.pluginId ?? "core",
      spec.title ?? spec.type,
      status,
      spec.phase ?? "",
      spec.permission ?? "site:manage",
      spec.createdBy ?? null,
      dedupeKey,
      total,
      retryableFlag,
      retryPayloadJson,
      safeSerializeMeta(spec.meta ?? {}),
      spec.cacheScope ?? null,
      spec.runAfter ?? null,
      status === "running" ? nowIso : null,
      nowIso,
      nowIso,
    );

  try {
    if (dedupeKey && spec.supersedeActive) {
      await db.batch([
        db
          .prepare(
            "UPDATE background_jobs SET status = 'cancelled', retryable = 0, finished_at = ?, updated_at = ?, " +
              "last_error = 'adminTasks.errSuperseded' " +
              "WHERE dedupe_key = ? AND status IN ('scheduled', 'queued', 'running')",
          )
          .bind(nowIso, nowIso, dedupeKey),
        insertStmt,
      ]);
    } else {
      await insertStmt.run();
    }
    return await getJobById(db, id);
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return null;
    if (dedupeKey && isUniqueDedupeError(err)) {
      return findActiveJobByDedupeKey(db, dedupeKey);
    }
    throw err;
  }
}

export async function scheduleDebouncedBackgroundJob(
  db: D1Database,
  env: RinEnv,
  spec: ScheduleDebouncedJobSpec,
): Promise<{ job: BackgroundJobDTO | null; enqueued: boolean }> {
  const delaySeconds = Math.max(1, Math.min(3600, Math.round(spec.delaySeconds)));
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const runAfter = new Date(nowMs + delaySeconds * 1000).toISOString();
  const retryPayloadJson = spec.retryable ? safeSerializeRetryPayload(spec.data) : null;

  const bumpExisting = async (): Promise<{ job: BackgroundJobDTO | null; conflicted: boolean }> => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const existing = await findActiveJobByDedupeKey(db, spec.dedupeKey);
      if (!existing) return { job: null, conflicted: false };
      const mergedMeta = spec.mergeMeta
        ? spec.mergeMeta(existing.meta, spec.meta ?? {})
        : { ...existing.meta, ...(spec.meta ?? {}) };
      const resetClause =
        existing.status !== "scheduled"
          ? ", total = 1, completed = 0, skipped = 0, failed = 0, phase = '', started_at = NULL, finished_at = NULL, last_error = NULL, errors_json = '[]'"
          : "";
      const row = await db
        .prepare(
          "UPDATE background_jobs SET generation = CAST(generation AS INTEGER) + 1, status = 'scheduled', run_after = ?, " +
            "meta_json = ?, retry_payload_json = COALESCE(?, retry_payload_json), " +
            "retryable = CASE WHEN COALESCE(?, retry_payload_json) IS NOT NULL AND ? = 1 THEN 1 ELSE 0 END, " +
            `cache_scope = COALESCE(?, cache_scope), updated_at = ?${resetClause} ` +
            "WHERE id = ? AND CAST(generation AS INTEGER) = ? AND status IN ('scheduled', 'queued', 'running') RETURNING *",
        )
        .bind(
          runAfter,
          safeSerializeMeta(mergedMeta),
          retryPayloadJson,
          retryPayloadJson,
          spec.retryable ? 1 : 0,
          spec.cacheScope ?? null,
          nowIso,
          existing.id,
          existing.generation,
        )
        .first<Parameters<typeof mapJobRow>[0]>();
      if (row) return { job: mapJobRow(row), conflicted: false };
    }
    return { job: null, conflicted: true };
  };

  let job: BackgroundJobDTO | null = null;
  try {
    const bumped = await bumpExisting();
    if (bumped.conflicted) {
      throw new Error(`Concurrent update conflict while scheduling job "${spec.dedupeKey}"`);
    }
    job =
      bumped.job ??
      (await createBackgroundJob(db, {
        type: spec.type,
        pluginId: spec.pluginId,
        title: spec.title,
        permission: spec.permission,
        createdBy: spec.createdBy,
        dedupeKey: spec.dedupeKey,
        total: 1,
        status: "scheduled",
        runAfter,
        retryable: spec.retryable,
        retryPayload: spec.data,
        meta: spec.meta,
        cacheScope: spec.cacheScope,
      }));
  } catch (err) {
    if (!handleMissingJobsTable(db, err)) throw err;
  }

  try {
    await enqueueTask(
      env,
      {
        type: spec.type,
        data: spec.data,
        ...(job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {}),
      },
      { delaySeconds },
    );
  } catch (err) {
    if (job) {
      await finishJob(db, job.id, "failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
  return { job, enqueued: true };
}

export async function cancelBackgroundJob(
  db: D1Database,
  jobId: string,
): Promise<BackgroundJobDTO | null> {
  const nowIso = new Date().toISOString();
  try {
    await db
      .prepare(
        "UPDATE background_jobs SET status = 'cancelled', retryable = 0, run_after = NULL, finished_at = ?, updated_at = ?, " +
          "last_error = 'adminTasks.errCancelledByUser' WHERE id = ? AND status IN ('scheduled', 'queued', 'running')",
      )
      .bind(nowIso, nowIso, jobId)
      .run();
    return getJobById(db, jobId);
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return null;
    throw err;
  }
}

export async function retryBackgroundJob(
  db: D1Database,
  env: RinEnv,
  jobId: string,
  createdBy?: number | null,
): Promise<BackgroundJobDTO | null> {
  const raw = await getRawJobById(db, jobId);
  if (!raw?.retryable || !raw.retry_payload_json) return null;
  if (raw.status !== "failed") return null;
  const payload = safeJsonParse<Record<string, unknown> | null>(raw.retry_payload_json, null);
  if (!payload || typeof payload !== "object") return null;
  const created = await createBackgroundJob(db, {
    type: raw.type,
    pluginId: raw.plugin_id,
    title: raw.title,
    permission: raw.permission,
    createdBy: createdBy ?? raw.created_by,
    dedupeKey: raw.dedupe_key,
    total: 1,
    retryable: true,
    retryPayload: payload,
    meta: parseJobMeta(raw.meta_json),
    cacheScope: raw.cache_scope,
    supersedeActive: true,
  });
  if (!created) return null;
  try {
    await enqueueTask(env, {
      type: raw.type,
      data: payload,
      _job: { id: created.id, generation: created.generation, managed: true },
    });
  } catch (err) {
    await finishJob(db, created.id, "failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
  return created;
}

export async function promoteScheduledJobForRunNow(
  db: D1Database,
  jobId: string,
): Promise<{
  job: BackgroundJobDTO;
  payload: Record<string, unknown> | null;
  prevGeneration: number;
  prevRunAfter: string | null;
} | null> {
  const raw = await getRawJobById(db, jobId);
  if (raw?.status !== "scheduled") return null;
  const nowIso = new Date().toISOString();
  const prevGeneration = Math.trunc(Number(raw.generation ?? 1));
  const prevRunAfter = raw.run_after;
  const updated = await db
    .prepare(
      "UPDATE background_jobs SET status = 'queued', generation = CAST(generation AS INTEGER) + 1, " +
        "run_after = NULL, updated_at = ? WHERE id = ? AND status = 'scheduled' RETURNING *",
    )
    .bind(nowIso, jobId)
    .first<Parameters<typeof mapJobRow>[0]>();
  if (!updated) return null;
  const payload = updated.retry_payload_json
    ? safeJsonParse<Record<string, unknown> | null>(updated.retry_payload_json, null)
    : null;
  return { job: mapJobRow(updated), payload, prevGeneration, prevRunAfter };
}

export async function restoreScheduledJob(
  db: D1Database,
  jobId: string,
  prevGeneration: number,
  prevRunAfter: string | null,
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    await db
      .prepare(
        "UPDATE background_jobs SET status = 'scheduled', generation = ?, run_after = ?, updated_at = ? " +
          "WHERE id = ? AND status = 'queued'",
      )
      .bind(prevGeneration, prevRunAfter, nowIso, jobId)
      .run();
  } catch (err) {
    if (!handleMissingJobsTable(db, err)) throw err;
  }
}
