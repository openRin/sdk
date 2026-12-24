import {
  type AdminTranslateFn,
  formatIsoDateTime,
  formatRemainingSeconds,
} from "@openrin/admin-runtime";
import type { BackgroundJobDTO, BackgroundJobStatus } from "@openrin/contracts";
import type { RinBadgeTone } from "@openrin/ui";

export type TaskStatusFilter = BackgroundJobStatus | "";

const STATUS_BADGE_TONES: Record<BackgroundJobStatus, RinBadgeTone> = {
  running: "accent",
  scheduled: "warning",
  queued: "warning",
  completed: "success",
  failed: "danger",
  cancelled: "muted",
};

export function statusBadgeTone(status: BackgroundJobStatus): RinBadgeTone {
  return STATUS_BADGE_TONES[status] ?? "muted";
}

export function canRetryTask(
  job: Pick<BackgroundJobDTO, "retryable" | "status" | "meta">,
  dismissed = false,
): boolean {
  if (dismissed) return false;
  if (typeof job.meta?.dismissedAt === "string" && job.meta.dismissedAt.trim().length > 0) {
    return false;
  }
  return Boolean(job.retryable) && job.status === "failed";
}

export function isActiveTaskStatus(status: BackgroundJobStatus): boolean {
  return status === "scheduled" || status === "queued" || status === "running";
}

export function canCancelTask(job: Pick<BackgroundJobDTO, "status">): boolean {
  return isActiveTaskStatus(job.status);
}

export function isScheduledTaskDue(
  job: Pick<BackgroundJobDTO, "status" | "runAfter">,
  nowMs: number,
): boolean {
  return (
    job.status === "scheduled" &&
    Boolean(job.runAfter) &&
    formatRemainingSeconds(job.runAfter, nowMs) === 0
  );
}

export function hasTaskRowActions(
  job: Pick<BackgroundJobDTO, "status" | "retryable" | "meta">,
  isDismissibleFailure: boolean,
  isDismissed = false,
): boolean {
  return job.status === "scheduled" || canRetryTask(job, isDismissed) || isDismissibleFailure;
}

export function extractJobPaths(meta: Record<string, unknown> | undefined): string[] {
  if (!meta || !Array.isArray(meta.paths)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of meta.paths) {
    if (typeof p === "string") {
      const trimmed = p.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
  }
  return out;
}

export function extractJobReason(
  meta: Record<string, unknown> | undefined,
  t?: AdminTranslateFn,
): string {
  const raw = typeof meta?.reason === "string" ? meta.reason.trim() : "";
  if (!raw) return "";
  return t ? translateTaskText(raw, t) : raw;
}

export function extractJobSummary(
  meta: Record<string, unknown> | undefined,
  t: AdminTranslateFn,
): string {
  const raw = typeof meta?.summary === "string" ? meta.summary.trim() : "";
  if (!raw) return "";
  let params: Record<string, string | number> | undefined;
  const rawParams = meta?.summaryParams;
  if (rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)) {
    const clean: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(rawParams as Record<string, unknown>)) {
      if (typeof v === "string" || typeof v === "number") clean[k] = v;
    }
    if (Object.keys(clean).length > 0) params = clean;
  }
  return translateTaskText(raw, t, params);
}

export function translateJobPhase(phase: string | null | undefined, t: AdminTranslateFn): string {
  return translateTaskText(phase, t);
}

export function translateTaskText(
  raw: string | null | undefined,
  t: AdminTranslateFn,
  params?: Record<string, string | number>,
): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed.includes(".")) {
    const translated = t(
      trimmed as Parameters<AdminTranslateFn>[0],
      params as Parameters<AdminTranslateFn>[1],
    );
    if (translated && translated !== trimmed) return translated;
  }
  return trimmed;
}

export function translateTaskError(raw: string | null | undefined, t: AdminTranslateFn): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed === "adminTasks.errSuperseded" || trimmed === "Superseded by newer job") {
    return t("adminTasks.errSuperseded");
  }
  if (trimmed === "adminTasks.errCancelledByUser" || trimmed === "Cancelled by user") {
    return t("adminTasks.errCancelledByUser");
  }
  if (trimmed === "adminTasks.errTimedOut" || trimmed === "Task timed out or was interrupted") {
    return t("adminTasks.errTimedOut");
  }
  return translateTaskText(trimmed, t);
}

export function jobDisplayTitle(job: BackgroundJobDTO, t: AdminTranslateFn): string {
  return translateTaskText(job.title?.trim() || job.type, t);
}

export function jobProgressPercent(job: BackgroundJobDTO): number {
  if (job.total <= 0) return 0;
  const done = job.completed + job.skipped + job.failed;
  return Math.min(100, Math.round((done / job.total) * 100));
}

export function formatJobDuration(job: BackgroundJobDTO): string {
  if (!job.startedAt || !job.finishedAt) return "—";
  const ms = Date.parse(job.finishedAt) - Date.parse(job.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function jobPrimaryTimestamp(
  job: Pick<BackgroundJobDTO, "status" | "finishedAt" | "startedAt" | "createdAt">,
): string {
  if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") {
    return job.finishedAt || job.createdAt;
  }
  if (job.status === "running") {
    return job.startedAt || job.createdAt;
  }
  return job.createdAt;
}

export function formatJobTimestamp(iso: string | null | undefined, seconds = true): string {
  return formatIsoDateTime(iso, { seconds });
}

export function formatJobCompactTime(iso: string | null | undefined, nowMs = Date.now()): string {
  const formatted = formatIsoDateTime(iso, { seconds: false });
  if (!formatted) return "";
  const nowFormatted = formatIsoDateTime(new Date(nowMs).toISOString(), { seconds: false });
  if (
    formatted.length >= 16 &&
    nowFormatted.length >= 4 &&
    formatted.slice(0, 4) === nowFormatted.slice(0, 4)
  ) {
    return formatted.slice(5);
  }
  return formatted;
}

export function buildActiveJobSig(j: BackgroundJobDTO): string {
  return `${j.id}:${j.status}:${j.completed}:${j.skipped}:${j.failed}:${j.total}:${j.phase}:${j.runAfter ?? ""}:${j.updatedAt}`;
}

export function isSameLiveJob(a: BackgroundJobDTO, b: BackgroundJobDTO): boolean {
  return (
    a.updatedAt === b.updatedAt &&
    a.completed === b.completed &&
    a.skipped === b.skipped &&
    a.failed === b.failed &&
    a.status === b.status &&
    a.total === b.total &&
    a.phase === b.phase &&
    a.runAfter === b.runAfter
  );
}
