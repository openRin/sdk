import * as v from "../validate.ts";

export const BACKGROUND_JOB_STATUSES = [
  "scheduled",
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;

export type BackgroundJobStatus = (typeof BACKGROUND_JOB_STATUSES)[number];

export const ACTIVE_BACKGROUND_JOB_STATUSES: readonly BackgroundJobStatus[] = [
  "scheduled",
  "queued",
  "running",
];

export const TERMINAL_BACKGROUND_JOB_STATUSES: readonly BackgroundJobStatus[] = [
  "completed",
  "failed",
  "cancelled",
];

export interface BackgroundJobErrorEntry {
  message: string;
  at: string;
  item?: string;
}

export interface BackgroundJobDTO {
  id: string;
  type: string;
  pluginId: string;
  title: string;
  status: BackgroundJobStatus;
  phase: string;
  permission: string;
  createdBy: number | null;
  dedupeKey: string | null;
  generation: number;
  total: number;
  completed: number;
  skipped: number;
  failed: number;
  retryable: boolean;
  meta: Record<string, unknown>;
  errors: BackgroundJobErrorEntry[];
  lastError: string | null;
  cacheScope: string | null;
  runAfter: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CacheNoticeActionDTO {
  label: string;
  endpoint: string;
  method?: "POST" | "DELETE";
  body?: Record<string, unknown>;
  kind?: "run-now" | "sync" | "rerender" | "custom";
}

export interface CacheNoticeProgressDTO {
  completed: number;
  total: number;
  phase?: string;
  indeterminate?: boolean;
}

export interface CacheNoticeDTO {
  id: string;
  pluginId: string;
  tone: "info" | "warning" | "danger";
  blocking?: boolean;
  title: string;
  description: string;
  params?: Record<string, string | number>;
  progress?: CacheNoticeProgressDTO;
  runAfter?: string | null;
  action?: CacheNoticeActionDTO;
  detailTab?: "tasks" | "cache";
  meta?: Record<string, unknown>;
}

export interface TaskSummaryResponse {
  activeJobs: BackgroundJobDTO[];
  recentFailures: BackgroundJobDTO[];
  cacheNotices: CacheNoticeDTO[];
  serverTime: string;
}

export interface TaskListResponse {
  items: BackgroundJobDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TaskActionResponse {
  ok: boolean;
  job: BackgroundJobDTO | null;
}

export interface TaskHistoryClearResponse {
  ok: boolean;
  deleted: number;
}

export const TASK_RETENTION_DEFAULTS = {
  maxAgeDays: 7,
  maxCount: 200,
} as const;

export const TASK_RETENTION_LIMITS = {
  minAgeDays: 0,
  maxAgeDays: 365,
  minCount: 0,
  minEnabledCount: 10,
  maxCount: 2000,
} as const;

export interface TaskRetentionPolicy {
  /** Delete terminal jobs older than this many days (0 = disabled, 1..365). */
  maxAgeDays: number;
  /** Keep at most this many recent jobs before pruning older terminal jobs (0 = disabled, 10..2000). */
  maxCount: number;
}

export interface TaskRetentionResponse {
  policy: TaskRetentionPolicy;
}

export interface TaskRetentionUpdateResponse {
  ok: boolean;
  policy: TaskRetentionPolicy;
  pruned: number;
}

export const BackgroundJobStatusSchema = v.picklist(BACKGROUND_JOB_STATUSES);

export const TaskListQuerySchema = v.object({
  status: v.optional(BackgroundJobStatusSchema),
  type: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(120))),
  page: v.optional(v.number()),
  pageSize: v.optional(v.number()),
});
