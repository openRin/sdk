import type { BackgroundJobErrorEntry } from "@openrin/contracts";
import type { QueueTaskJobAdvanceDetail, QueueTaskJobHandle } from "@openrin/plugin-kernel/server";
import {
  getRawJobById,
  handleMissingJobsTable,
  MAX_JOB_ERRORS,
  MAX_JOB_ITEM_LENGTH,
  MAX_META_BYTES,
  parseJobErrors,
  safeSerializeBoundedJson,
  truncateErrorMessage,
  truncateText,
} from "./task-manager-queries.ts";

export async function markJobRunning(db: D1Database, jobId: string): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    await db
      .prepare(
        "UPDATE background_jobs SET status = 'running', run_after = NULL, " +
          "started_at = COALESCE(started_at, ?), updated_at = ? " +
          "WHERE id = ? AND status IN ('scheduled', 'queued', 'running')",
      )
      .bind(nowIso, nowIso, jobId)
      .run();
  } catch (err) {
    if (!handleMissingJobsTable(db, err)) throw err;
  }
}

async function appendJobErrorOptimistic(
  db: D1Database,
  jobId: string,
  entry: BackgroundJobErrorEntry,
  nowIso: string,
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const raw = await getRawJobById(db, jobId);
    if (!raw) return;
    const errors = parseJobErrors(raw.errors_json);
    errors.push(entry);
    const nextJson = JSON.stringify(errors.slice(-MAX_JOB_ERRORS));
    const res = await db
      .prepare(
        "UPDATE background_jobs SET errors_json = ?, updated_at = ? WHERE id = ? AND updated_at = ?",
      )
      .bind(nextJson, nowIso, jobId, raw.updated_at)
      .run();
    if (Number(res.meta?.changes ?? 0) > 0) return;
  }
}

export async function advanceJobProgress(
  db: D1Database,
  jobId: string,
  outcome: "completed" | "skipped" | "failed",
  detail?: QueueTaskJobAdvanceDetail,
): Promise<{ terminal: boolean }> {
  const nowIso = new Date().toISOString();
  const cInc = outcome === "completed" ? 1 : 0;
  const sInc = outcome === "skipped" ? 1 : 0;
  const fInc = outcome === "failed" ? 1 : 0;
  try {
    const truncatedError =
      outcome === "failed" && detail?.error ? truncateErrorMessage(detail.error) : undefined;
    const safeMetaPatch = detail?.metaPatch
      ? safeSerializeBoundedJson(detail.metaPatch, MAX_META_BYTES)
      : null;

    const doneExpr = `(CAST(completed AS INTEGER) + ${cInc} + CAST(skipped AS INTEGER) + ${sInc} + CAST(failed AS INTEGER) + ${fInc} >= CAST(total AS INTEGER))`;
    const nextStatusExpr = `CASE WHEN ${doneExpr} THEN CASE WHEN (CAST(failed AS INTEGER) + ${fInc}) > 0 AND (CAST(completed AS INTEGER) + ${cInc}) = 0 THEN 'failed' ELSE 'completed' END ELSE 'running' END`;
    const sets = [
      `completed = CAST(completed AS INTEGER) + ${cInc}`,
      `skipped = CAST(skipped AS INTEGER) + ${sInc}`,
      `failed = CAST(failed AS INTEGER) + ${fInc}`,
      `status = ${nextStatusExpr}`,
      "run_after = NULL",
      "started_at = COALESCE(started_at, ?)",
      `finished_at = CASE WHEN ${doneExpr} THEN ? ELSE finished_at END`,
      "updated_at = ?",
    ];
    const bindings: unknown[] = [nowIso, nowIso, nowIso];
    if (truncatedError !== undefined) {
      sets.push("last_error = ?");
      bindings.push(truncatedError);
    }
    if (safeMetaPatch !== null) {
      sets.push(
        "meta_json = json_patch(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END, ?)",
      );
      bindings.push(safeMetaPatch);
    }
    if (detail?.cacheScope) {
      sets.push("cache_scope = ?");
      bindings.push(detail.cacheScope);
    }
    bindings.push(jobId);
    const updated = await db
      .prepare(
        `UPDATE background_jobs SET ${sets.join(", ")} WHERE id = ? AND status IN ('scheduled', 'queued', 'running') RETURNING status`,
      )
      .bind(...bindings)
      .first<{ status?: string }>();
    if (truncatedError !== undefined) {
      const safeItem = detail?.item ? truncateText(detail.item, MAX_JOB_ITEM_LENGTH) : undefined;
      await appendJobErrorOptimistic(
        db,
        jobId,
        { message: truncatedError, at: nowIso, ...(safeItem ? { item: safeItem } : {}) },
        nowIso,
      );
    }
    const status = updated?.status;
    return { terminal: status === "completed" || status === "failed" };
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return { terminal: false };
    throw err;
  }
}

export async function updateJobPhase(
  db: D1Database,
  jobId: string,
  phase: string,
  metaPatch?: Record<string, unknown>,
  total?: number,
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    const sets = ["phase = ?"];
    const bindings: unknown[] = [phase];
    if (total !== undefined) {
      const safeTotal = Number.isFinite(total) ? Math.max(1, Math.trunc(total)) : 1;
      sets.push("total = ?");
      bindings.push(safeTotal);
    }
    const safeMetaPatch = metaPatch ? safeSerializeBoundedJson(metaPatch, MAX_META_BYTES) : null;
    if (safeMetaPatch !== null) {
      sets.push(
        "meta_json = json_patch(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END, ?)",
      );
      bindings.push(safeMetaPatch);
    }
    sets.push("updated_at = ?");
    bindings.push(nowIso, jobId);
    await db
      .prepare(
        `UPDATE background_jobs SET ${sets.join(", ")} WHERE id = ? AND status IN ('scheduled', 'queued', 'running')`,
      )
      .bind(...bindings)
      .run();
  } catch (err) {
    if (!handleMissingJobsTable(db, err)) throw err;
  }
}

export async function updateJobTotal(db: D1Database, jobId: string, total: number): Promise<void> {
  const nowIso = new Date().toISOString();
  const safeTotal = Number.isFinite(total) ? Math.max(1, Math.trunc(total)) : 1;
  try {
    await db
      .prepare("UPDATE background_jobs SET total = ?, updated_at = ? WHERE id = ?")
      .bind(safeTotal, nowIso, jobId)
      .run();
  } catch (err) {
    if (!handleMissingJobsTable(db, err)) throw err;
  }
}

export async function finishJob(
  db: D1Database,
  jobId: string,
  status: "completed" | "failed",
  options?: { error?: string; metaPatch?: Record<string, unknown> },
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    const sets = ["status = ?", "run_after = NULL", "finished_at = ?", "updated_at = ?"];
    const bindings: unknown[] = [status, nowIso, nowIso];
    if (status === "completed") {
      sets.push(
        "completed = CASE WHEN CAST(completed AS INTEGER) < CAST(total AS INTEGER) THEN CAST(total AS INTEGER) ELSE CAST(completed AS INTEGER) END",
      );
    }
    const truncatedError = options?.error ? truncateErrorMessage(options.error) : undefined;
    if (truncatedError !== undefined) {
      sets.push("last_error = ?");
      bindings.push(truncatedError);
    }
    const safeMetaPatch = options?.metaPatch
      ? safeSerializeBoundedJson(options.metaPatch, MAX_META_BYTES)
      : null;
    if (safeMetaPatch !== null) {
      sets.push(
        "meta_json = json_patch(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END, ?)",
      );
      bindings.push(safeMetaPatch);
    }
    bindings.push(jobId);
    await db
      .prepare(
        `UPDATE background_jobs SET ${sets.join(", ")} WHERE id = ? AND status IN ('scheduled', 'queued', 'running')`,
      )
      .bind(...bindings)
      .run();
    if (truncatedError !== undefined) {
      await appendJobErrorOptimistic(db, jobId, { message: truncatedError, at: nowIso }, nowIso);
    }
  } catch (err) {
    if (!handleMissingJobsTable(db, err)) throw err;
  }
}

export function createQueueTaskJobHandle(
  db: D1Database,
  jobId: string,
  generation: number,
  onMutated: (info: { terminal?: boolean; cacheScope?: string | null }) => void,
): QueueTaskJobHandle {
  return {
    id: jobId,
    generation,
    async isCancelled() {
      const current = await getRawJobById(db, jobId);
      if (!current) return false;
      return (
        current.status === "cancelled" || Math.trunc(Number(current.generation ?? 1)) > generation
      );
    },
    async advance(outcome, detail) {
      const res = await advanceJobProgress(db, jobId, outcome, detail);
      onMutated({ terminal: res.terminal, cacheScope: detail?.cacheScope });
    },
    async setPhase(phase, metaPatch) {
      await updateJobPhase(db, jobId, phase, metaPatch);
    },
    async setTotal(total) {
      await updateJobTotal(db, jobId, total);
    },
    async complete(metaPatch) {
      await finishJob(db, jobId, "completed", { metaPatch });
      onMutated({ terminal: true });
    },
    async fail(error, metaPatch) {
      await finishJob(db, jobId, "failed", { error, metaPatch });
      onMutated({ terminal: true });
    },
  };
}
