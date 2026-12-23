import {
  ACTIVE_BACKGROUND_JOB_STATUSES,
  type BackgroundJobDTO,
  type BackgroundJobErrorEntry,
  type BackgroundJobStatus,
  TASK_RETENTION_DEFAULTS,
  TASK_RETENTION_LIMITS,
  type TaskRetentionPolicy,
  TERMINAL_BACKGROUND_JOB_STATUSES,
  type UserDTO,
} from "@openrin/contracts";
import { isMissingTableError, SETTING_KEYS } from "@openrin/core";
import { safeJsonParse } from "./utils.ts";

export const MAX_JOB_ERRORS = 20;
export const MAX_JOB_ERROR_LENGTH = 240;
export const MAX_JOB_ITEM_LENGTH = 120;
export const MAX_RETRY_PAYLOAD_BYTES = 16_384;
export const MAX_META_BYTES = 16_384;
export const STALE_RUNNING_JOB_MS = 10 * 60_000;
export const STALE_SCHEDULED_GRACE_MS = 5 * 60_000;
export const RECENT_FAILURE_WINDOW_MS = 24 * 60 * 60_000;
export const PRUNE_MAX_AGE_MS = TASK_RETENTION_DEFAULTS.maxAgeDays * 24 * 60 * 60_000;
export const PRUNE_KEEP_LIMIT = TASK_RETENTION_DEFAULTS.maxCount;

export function normalizeTaskRetentionPolicy(raw: unknown): TaskRetentionPolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...TASK_RETENTION_DEFAULTS };
  }
  const rec = raw as { maxAgeDays?: unknown; maxCount?: unknown };
  const rawAge = Number(rec.maxAgeDays);
  const rawCount = Number(rec.maxCount);
  const maxAgeDays = Number.isFinite(rawAge)
    ? Math.min(TASK_RETENTION_LIMITS.maxAgeDays, Math.max(0, Math.trunc(rawAge)))
    : TASK_RETENTION_DEFAULTS.maxAgeDays;
  let maxCount = Number.isFinite(rawCount)
    ? Math.min(TASK_RETENTION_LIMITS.maxCount, Math.max(0, Math.trunc(rawCount)))
    : TASK_RETENTION_DEFAULTS.maxCount;
  if (maxCount > 0 && maxCount < TASK_RETENTION_LIMITS.minEnabledCount) {
    maxCount = TASK_RETENTION_LIMITS.minEnabledCount;
  }
  if (maxAgeDays === 0 && maxCount === 0) {
    return { ...TASK_RETENTION_DEFAULTS };
  }
  return { maxAgeDays, maxCount };
}

export function validateTaskRetentionPolicyInput(raw: unknown): TaskRetentionPolicy | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as { maxAgeDays?: unknown; maxCount?: unknown };
  const age = rec.maxAgeDays;
  const count = rec.maxCount;
  if (typeof age !== "number" || !Number.isInteger(age)) return null;
  if (typeof count !== "number" || !Number.isInteger(count)) return null;
  if (age < TASK_RETENTION_LIMITS.minAgeDays || age > TASK_RETENTION_LIMITS.maxAgeDays) return null;
  if (
    count !== 0 &&
    (count < TASK_RETENTION_LIMITS.minEnabledCount || count > TASK_RETENTION_LIMITS.maxCount)
  ) {
    return null;
  }
  if (age === 0 && count === 0) return null;
  return { maxAgeDays: age, maxCount: count };
}

export async function getTaskRetentionPolicy(db: D1Database): Promise<TaskRetentionPolicy> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.TASKS_RETENTION)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return { ...TASK_RETENTION_DEFAULTS };
    return normalizeTaskRetentionPolicy(safeJsonParse<unknown>(row.value_json, null));
  } catch (err) {
    if (isMissingTableError(err)) return { ...TASK_RETENTION_DEFAULTS };
    throw err;
  }
}

export async function saveTaskRetentionPolicy(
  db: D1Database,
  policy: TaskRetentionPolicy,
): Promise<TaskRetentionPolicy> {
  const normalized = normalizeTaskRetentionPolicy(policy);
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(SETTING_KEYS.TASKS_RETENTION, JSON.stringify(normalized), nowIso)
    .run();
  return normalized;
}

export interface RawBackgroundJobRow {
  id: string;
  type: string;
  plugin_id: string;
  title: string;
  status: string;
  phase: string;
  permission: string;
  created_by: number | null;
  dedupe_key: string | null;
  generation: number;
  total: number;
  completed: number;
  skipped: number;
  failed: number;
  retryable: number;
  retry_payload_json: string | null;
  meta_json: string;
  errors_json: string;
  last_error: string | null;
  cache_scope: string | null;
  run_after: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

const MISSING_TABLE_WARN_INTERVAL_MS = 5 * 60_000;
let lastMissingTableWarnAt = 0;

export function handleMissingJobsTable(_db: D1Database, err: unknown): boolean {
  if (!isMissingTableError(err)) return false;
  const now = Date.now();
  if (now - lastMissingTableWarnAt >= MISSING_TABLE_WARN_INTERVAL_MS) {
    lastMissingTableWarnAt = now;
    console.warn(
      "[task-manager] background_jobs table is missing; run pending database migrations (0003_background_jobs.sql).",
    );
  }
  return true;
}

export function truncateText(raw: string, maxLen: number): string {
  const cleaned = raw.trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export function truncateErrorMessage(raw: string): string {
  return truncateText(raw, MAX_JOB_ERROR_LENGTH);
}

export function safeSerializeBoundedJson(payload: unknown, maxBytes: number): string | null {
  if (!payload || typeof payload !== "object") return null;
  try {
    const json = JSON.stringify(payload);
    return new TextEncoder().encode(json).byteLength > maxBytes ? null : json;
  } catch {
    return null;
  }
}

export function safeSerializeRetryPayload(payload: unknown): string | null {
  return safeSerializeBoundedJson(payload, MAX_RETRY_PAYLOAD_BYTES);
}

export function safeSerializeMeta(meta: unknown): string {
  return safeSerializeBoundedJson(meta, MAX_META_BYTES) ?? "{}";
}

export function parseJobErrors(raw: string | null | undefined): BackgroundJobErrorEntry[] {
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  const out: BackgroundJobErrorEntry[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { message?: unknown; at?: unknown; item?: unknown };
    if (typeof rec.message !== "string") continue;
    out.push({
      message: rec.message,
      at: typeof rec.at === "string" ? rec.at : "",
      ...(typeof rec.item === "string" && rec.item ? { item: rec.item } : {}),
    });
  }
  return out;
}

export function parseJobMeta(raw: string | null | undefined): Record<string, unknown> {
  const parsed = safeJsonParse<unknown>(raw, {});
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

export function mapJobRow(row: RawBackgroundJobRow): BackgroundJobDTO {
  return {
    id: row.id,
    type: row.type,
    pluginId: row.plugin_id,
    title: row.title,
    status: row.status as BackgroundJobStatus,
    phase: row.phase,
    permission: row.permission,
    createdBy: row.created_by,
    dedupeKey: row.dedupe_key,
    generation: Math.trunc(Number(row.generation ?? 1)),
    total: Math.max(0, Math.trunc(Number(row.total ?? 0))),
    completed: Math.max(0, Math.trunc(Number(row.completed ?? 0))),
    skipped: Math.max(0, Math.trunc(Number(row.skipped ?? 0))),
    failed: Math.max(0, Math.trunc(Number(row.failed ?? 0))),
    retryable: Boolean(row.retryable),
    meta: parseJobMeta(row.meta_json),
    errors: parseJobErrors(row.errors_json),
    lastError: row.last_error,
    cacheScope: row.cache_scope,
    runAfter: row.run_after,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function hasFullJobVisibility(
  user: UserDTO | null | undefined,
  permissions: readonly string[],
): boolean {
  return Boolean(user && (user.role === "admin" || permissions.includes("site:manage")));
}

export function canAccessJob(
  user: UserDTO | null | undefined,
  permissions: readonly string[],
  job: Pick<BackgroundJobDTO, "permission" | "createdBy">,
): boolean {
  if (!user) return false;
  if (hasFullJobVisibility(user, permissions)) return true;
  if (!permissions.includes(job.permission)) return false;
  return job.createdBy === user.id || job.createdBy === null;
}

export function buildJobScopeWhere(
  user: UserDTO | null | undefined,
  permissions: readonly string[],
  options?: { ownOnly?: boolean },
): { clause: string; bindings: unknown[] } | null {
  if (!user) return null;
  if (hasFullJobVisibility(user, permissions)) return { clause: "1 = 1", bindings: [] };
  const uniquePerms = [...new Set(permissions.filter(Boolean))].slice(0, 64);
  if (uniquePerms.length === 0) return null;
  const ownerClause = options?.ownOnly
    ? "created_by = ?"
    : "(created_by = ? OR created_by IS NULL)";
  return {
    clause: `permission IN (${uniquePerms.map(() => "?").join(", ")}) AND ${ownerClause}`,
    bindings: [...uniquePerms, user.id],
  };
}

export async function getRawJobById(
  db: D1Database,
  id: string,
): Promise<RawBackgroundJobRow | null> {
  try {
    return await db
      .prepare("SELECT * FROM background_jobs WHERE id = ? LIMIT 1")
      .bind(id)
      .first<RawBackgroundJobRow>();
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return null;
    throw err;
  }
}

export async function getJobById(db: D1Database, id: string): Promise<BackgroundJobDTO | null> {
  const row = await getRawJobById(db, id);
  return row ? mapJobRow(row) : null;
}

export async function findActiveJobByDedupeKey(
  db: D1Database,
  dedupeKey: string,
): Promise<BackgroundJobDTO | null> {
  try {
    const placeholders = ACTIVE_BACKGROUND_JOB_STATUSES.map(() => "?").join(", ");
    const row = await db
      .prepare(
        `SELECT * FROM background_jobs WHERE dedupe_key = ? AND status IN (${placeholders}) ORDER BY updated_at DESC LIMIT 1`,
      )
      .bind(dedupeKey, ...ACTIVE_BACKGROUND_JOB_STATUSES)
      .first<RawBackgroundJobRow>();
    return row ? mapJobRow(row) : null;
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return null;
    throw err;
  }
}

export async function listSummaryJobs(
  db: D1Database,
  user: UserDTO | null | undefined,
  permissions: readonly string[],
  nowMs = Date.now(),
): Promise<{ activeJobs: BackgroundJobDTO[]; recentFailures: BackgroundJobDTO[] }> {
  const scope = buildJobScopeWhere(user, permissions);
  if (!scope) return { activeJobs: [], recentFailures: [] };
  const activePh = ACTIVE_BACKGROUND_JOB_STATUSES.map(() => "?").join(", ");
  const sinceIso = new Date(nowMs - RECENT_FAILURE_WINDOW_MS).toISOString();
  try {
    const [activeRes, failedRes] = await db.batch([
      db
        .prepare(
          `SELECT * FROM background_jobs WHERE ${scope.clause} AND status IN (${activePh}) ORDER BY updated_at DESC LIMIT 20`,
        )
        .bind(...scope.bindings, ...ACTIVE_BACKGROUND_JOB_STATUSES),
      db
        .prepare(
          `SELECT * FROM background_jobs WHERE ${scope.clause} AND status = 'failed' AND finished_at >= ? ` +
            "AND (CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.dismissedAt') END) IS NULL " +
            "ORDER BY finished_at DESC LIMIT 10",
        )
        .bind(...scope.bindings, sinceIso),
    ]);
    return {
      activeJobs: ((activeRes?.results ?? []) as RawBackgroundJobRow[]).map(mapJobRow),
      recentFailures: ((failedRes?.results ?? []) as RawBackgroundJobRow[]).map(mapJobRow),
    };
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return { activeJobs: [], recentFailures: [] };
    throw err;
  }
}

export async function listJobsPaginated(
  db: D1Database,
  user: UserDTO | null | undefined,
  permissions: readonly string[],
  options: { status?: BackgroundJobStatus; type?: string; page?: number; pageSize?: number },
): Promise<{ items: BackgroundJobDTO[]; total: number; page: number; pageSize: number }> {
  const rawPage = Number(options.page ?? 1);
  const page = Number.isFinite(rawPage) ? Math.min(10_000, Math.max(1, Math.trunc(rawPage))) : 1;
  const rawSize = Number(options.pageSize ?? 20);
  const pageSize = Number.isFinite(rawSize) ? Math.min(50, Math.max(1, Math.trunc(rawSize))) : 20;
  const scope = buildJobScopeWhere(user, permissions);
  if (!scope) return { items: [], total: 0, page, pageSize };

  const clauses = [scope.clause];
  const bindings: unknown[] = [...scope.bindings];
  if (options.status) {
    clauses.push("status = ?");
    bindings.push(options.status);
  }
  if (options.type) {
    clauses.push("type = ?");
    bindings.push(options.type.slice(0, 120));
  }
  const where = clauses.join(" AND ");
  try {
    const [countRes, rowsRes] = await db.batch([
      db.prepare(`SELECT COUNT(*) AS cnt FROM background_jobs WHERE ${where}`).bind(...bindings),
      db
        .prepare(
          `SELECT * FROM background_jobs WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        )
        .bind(...bindings, pageSize, (page - 1) * pageSize),
    ]);
    const total = Math.max(
      0,
      Math.trunc(Number((countRes?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0)),
    );
    return {
      items: ((rowsRes?.results ?? []) as RawBackgroundJobRow[]).map(mapJobRow),
      total,
      page,
      pageSize,
    };
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return { items: [], total: 0, page, pageSize };
    throw err;
  }
}

export async function clearTerminalJobs(
  db: D1Database,
  user: UserDTO | null | undefined,
  permissions: readonly string[],
): Promise<number> {
  const scope = buildJobScopeWhere(user, permissions, { ownOnly: true });
  if (!scope) return 0;
  const termPh = TERMINAL_BACKGROUND_JOB_STATUSES.map(() => "?").join(", ");
  try {
    const res = await db
      .prepare(`DELETE FROM background_jobs WHERE ${scope.clause} AND status IN (${termPh})`)
      .bind(...scope.bindings, ...TERMINAL_BACKGROUND_JOB_STATUSES)
      .run();
    return Number(res.meta?.changes ?? 0);
  } catch (err) {
    if (handleMissingJobsTable(db, err)) return 0;
    throw err;
  }
}
