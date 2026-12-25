import type {
  BackgroundJobDTO,
  BackgroundJobStatus,
  CacheNoticeDTO,
  TaskActionResponse,
  TaskHistoryClearResponse,
  TaskListResponse,
  TaskRetentionPolicy,
  TaskRetentionResponse,
  TaskRetentionUpdateResponse,
  TaskSummaryResponse,
} from "@openrin/contracts";
import { toast } from "@openrin/ui";
import { computed, reactive } from "vue";
import { ApiClientError, apiRequest, mutateJson, onApiResponse } from "./http.ts";
import { useAdminI18n } from "./i18n.ts";
import { toastApiError } from "./ui-utils.ts";

const SUMMARY_PATH = "/api/v1/admin/tasks/summary";
const TASKS_BASE_PATH = "/api/v1/admin/tasks";
const POLL_INTERVAL_MS = 1800;
const DUE_POLL_INTERVAL_MS = 600;
const DUE_FAST_POLL_WINDOW_MS = 10_000;
const RUN_AFTER_BOUNDARY_BUFFER_MS = 150;
const MIN_BOUNDARY_POLL_MS = 100;
const IDLE_WATCH_POLL_MS = 4000;
const MAX_POLL_ERRORS = 5;
const FOLLOWUP_REFRESH_DELAY_MS = 1000;
const MUTATION_REFRESH_DEBOUNCE_MS = 250;
const DISMISSED_FAILURES_STORAGE_KEY = "rin.tasks.dismissedFailures";
const MAX_DISMISSED_FAILURE_IDS = 50;

function loadDismissedFailureIds(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(DISMISSED_FAILURES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((id): id is string => typeof id === "string" && id.length > 0)
      .slice(-MAX_DISMISSED_FAILURE_IDS);
  } catch {
    return [];
  }
}

function saveDismissedFailureIds(ids: readonly string[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      DISMISSED_FAILURES_STORAGE_KEY,
      JSON.stringify(ids.slice(-MAX_DISMISSED_FAILURE_IDS)),
    );
  } catch {
    // Storage quota or privacy mode may disallow persistence; keep in-memory state.
  }
}

export const taskSummaryState = reactive({
  activeJobs: [] as BackgroundJobDTO[],
  recentFailures: [] as BackgroundJobDTO[],
  cacheNotices: [] as CacheNoticeDTO[],
  serverTime: "",
  loaded: false,
  loading: false,
  minimized: false,
  dismissedFailureIds: loadDismissedFailureIds(),
});

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let followupTimer: ReturnType<typeof setTimeout> | null = null;
let mutationRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let inflightSummary: Promise<TaskSummaryResponse | null> | null = null;
let summarySeq = 0;
let consecutivePollErrors = 0;
let liveWatchers = 0;
let visibilityBound = false;
let mutationHookUnregister: (() => void) | null = null;
let currentNowTick = 0;
let serverClockOffsetMs = 0;
const dueBoundaryFired = new Set<string>();

export const taskNowMs = reactive({ value: Date.now() });
let countdownTimer: ReturnType<typeof setInterval> | null = null;

function getServerNowMs(): number {
  return Date.now() + serverClockOffsetMs;
}

function collectScheduledDeadlines(): Array<{ key: string; targetMs: number }> {
  const out: Array<{ key: string; targetMs: number }> = [];
  for (const job of taskSummaryState.activeJobs) {
    if (job.status === "scheduled" && job.runAfter) {
      const targetMs = Date.parse(job.runAfter);
      if (Number.isFinite(targetMs)) {
        out.push({ key: `job:${job.id}:${job.runAfter}`, targetMs });
      }
    }
  }
  for (const notice of taskSummaryState.cacheNotices) {
    if (notice.runAfter) {
      const targetMs = Date.parse(notice.runAfter);
      if (Number.isFinite(targetMs)) {
        out.push({ key: `notice:${notice.id}:${notice.runAfter}`, targetMs });
      }
    }
  }
  return out;
}

function pruneDueBoundaryFired(): void {
  if (dueBoundaryFired.size === 0) return;
  const activeKeys = new Set(collectScheduledDeadlines().map((d) => d.key));
  for (const key of dueBoundaryFired) {
    if (!activeKeys.has(key)) dueBoundaryFired.delete(key);
  }
}

function computeNextPollDelayMs(delayOverrideMs?: number): number {
  if (!hasActiveTaskActivity.value) {
    return liveWatchers > 0 ? (delayOverrideMs ?? IDLE_WATCH_POLL_MS) : -1;
  }
  if (delayOverrideMs !== undefined) return delayOverrideMs;
  const deadlines = collectScheduledDeadlines();
  if (deadlines.length === 0) return POLL_INTERVAL_MS;
  const nowMs = getServerNowMs();
  let earliestFutureDelta: number | null = null;
  let hasRecentlyDue = false;
  for (const { targetMs } of deadlines) {
    const delta = targetMs - nowMs;
    if (delta <= 0) {
      if (-delta <= DUE_FAST_POLL_WINDOW_MS) {
        hasRecentlyDue = true;
      }
    } else if (earliestFutureDelta === null || delta < earliestFutureDelta) {
      earliestFutureDelta = delta;
    }
  }
  if (hasRecentlyDue) return DUE_POLL_INTERVAL_MS;
  if (earliestFutureDelta !== null && earliestFutureDelta <= POLL_INTERVAL_MS) {
    return Math.max(MIN_BOUNDARY_POLL_MS, earliestFutureDelta + RUN_AFTER_BOUNDARY_BUFFER_MS);
  }
  return POLL_INTERVAL_MS;
}

function stopCountdownTimer() {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function ensureCountdownTimer() {
  if (typeof window === "undefined") return;
  const needsTick =
    taskSummaryState.activeJobs.some((j) => j.status === "scheduled" && Boolean(j.runAfter)) ||
    taskSummaryState.cacheNotices.some((n) => Boolean(n.runAfter));
  if (needsTick && countdownTimer === null) {
    taskNowMs.value = getServerNowMs();
    countdownTimer = setInterval(() => {
      const nowMs = getServerNowMs();
      taskNowMs.value = nowMs;
      const dueKeys = collectScheduledDeadlines()
        .filter((d) => d.targetMs <= nowMs && !dueBoundaryFired.has(d.key))
        .map((d) => d.key);
      if (dueKeys.length > 0) {
        for (const key of dueKeys) dueBoundaryFired.add(key);
        if (isDocumentVisible() && !inflightSummary) {
          void refreshTaskSummary(true);
        }
      }
    }, 1000);
  } else if (!needsTick && countdownTimer !== null) {
    stopCountdownTimer();
  }
}

export const visibleRecentFailures = computed(() => {
  const dismissed = new Set(taskSummaryState.dismissedFailureIds);
  return taskSummaryState.recentFailures.filter((f) => !dismissed.has(f.id));
});

export const hasActiveTaskActivity = computed(
  () =>
    taskSummaryState.activeJobs.length > 0 ||
    taskSummaryState.cacheNotices.some((n) => Boolean(n.progress) || Boolean(n.runAfter)),
);

export const hasOverlayContent = computed(
  () =>
    taskSummaryState.activeJobs.length > 0 ||
    taskSummaryState.cacheNotices.length > 0 ||
    visibleRecentFailures.value.length > 0,
);

function stopPolling() {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function isDocumentVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}

function clearFollowupTimer() {
  if (followupTimer !== null) {
    clearTimeout(followupTimer);
    followupTimer = null;
  }
}

function scheduleNextPoll(delayOverrideMs?: number) {
  stopPolling();
  if (!isDocumentVisible()) return;
  const delay = computeNextPollDelayMs(delayOverrideMs);
  if (delay < 0) return;
  pollTimer = setTimeout(() => {
    if (!inflightSummary) {
      void refreshTaskSummary(true);
    }
  }, delay);
}

function scheduleFollowupRefreshIfIdle() {
  clearFollowupTimer();
  if (hasActiveTaskActivity.value) return;
  followupTimer = setTimeout(() => {
    followupTimer = null;
    void refreshTaskSummary(true);
  }, FOLLOWUP_REFRESH_DELAY_MS);
}

export function acquireTaskLivePolling(): () => void {
  liveWatchers += 1;
  bindLifecycleListeners();
  scheduleNextPoll();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    liveWatchers = Math.max(0, liveWatchers - 1);
    scheduleNextPoll();
  };
}

function handleVisibilityChange() {
  if (isDocumentVisible() && (hasActiveTaskActivity.value || liveWatchers > 0)) {
    ensureCountdownTimer();
    void refreshTaskSummary(true);
  } else if (!isDocumentVisible()) {
    stopPolling();
    stopCountdownTimer();
  }
}

function bindLifecycleListeners() {
  if (typeof document !== "undefined" && !visibilityBound) {
    visibilityBound = true;
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  if (!mutationHookUnregister) {
    mutationHookUnregister = onApiResponse((res, meta) => {
      if (meta.method === "GET" || meta.method === "HEAD" || meta.method === "OPTIONS") return;
      if (meta.path.startsWith(TASKS_BASE_PATH) || meta.path.startsWith("/api/v1/auth/")) return;
      if (!taskSummaryState.loaded) return;
      if (res.status !== 202 && res.headers.get("X-Rin-Task-Queued")?.trim() !== "1") {
        return;
      }
      if (mutationRefreshTimer !== null) clearTimeout(mutationRefreshTimer);
      mutationRefreshTimer = setTimeout(() => {
        mutationRefreshTimer = null;
        void refreshTaskSummary(true);
      }, MUTATION_REFRESH_DEBOUNCE_MS);
    });
  }
}

export async function refreshTaskSummary(force = false): Promise<TaskSummaryResponse | null> {
  bindLifecycleListeners();
  if (inflightSummary && !force) return inflightSummary;
  stopPolling();
  const seq = ++summarySeq;
  taskSummaryState.loading = true;
  const req = (async () => {
    try {
      const res = await apiRequest<TaskSummaryResponse>(SUMMARY_PATH);
      if (seq !== summarySeq) return null;
      taskSummaryState.activeJobs = Array.isArray(res?.activeJobs) ? res.activeJobs : [];
      taskSummaryState.recentFailures = Array.isArray(res?.recentFailures)
        ? res.recentFailures
        : [];
      taskSummaryState.cacheNotices = Array.isArray(res?.cacheNotices) ? res.cacheNotices : [];
      taskSummaryState.serverTime = typeof res?.serverTime === "string" ? res.serverTime : "";
      if (taskSummaryState.serverTime) {
        const parsedServerMs = Date.parse(taskSummaryState.serverTime);
        if (Number.isFinite(parsedServerMs)) {
          serverClockOffsetMs = parsedServerMs - Date.now();
        }
      }
      taskSummaryState.loaded = true;
      currentNowTick += 1;
      if (currentNowTick > 0) taskNowMs.value = getServerNowMs();
      pruneDueBoundaryFired();
      consecutivePollErrors = 0;
      ensureCountdownTimer();
      scheduleNextPoll();
      return res;
    } catch {
      if (seq === summarySeq) {
        consecutivePollErrors += 1;
        if (
          (hasActiveTaskActivity.value || liveWatchers > 0) &&
          isDocumentVisible() &&
          consecutivePollErrors < MAX_POLL_ERRORS
        ) {
          scheduleNextPoll(Math.min(15_000, POLL_INTERVAL_MS * 2 ** consecutivePollErrors));
        } else {
          stopPolling();
          if (consecutivePollErrors >= MAX_POLL_ERRORS) {
            stopCountdownTimer();
          }
        }
      }
      return null;
    } finally {
      if (seq === summarySeq) {
        taskSummaryState.loading = false;
        inflightSummary = null;
      }
    }
  })();
  inflightSummary = req;
  return req;
}

export async function listTasks(params: {
  status?: BackgroundJobStatus | "";
  type?: string;
  page?: number;
  pageSize?: number;
}): Promise<TaskListResponse> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.type?.trim()) qs.set("type", params.type.trim());
  if (params.page && params.page > 1) qs.set("page", String(params.page));
  if (params.pageSize) qs.set("pageSize", String(params.pageSize));
  const suffix = qs.toString();
  return apiRequest<TaskListResponse>(`${TASKS_BASE_PATH}${suffix ? `?${suffix}` : ""}`);
}

export async function getTaskById(jobId: string): Promise<BackgroundJobDTO | null> {
  try {
    const res = await apiRequest<{ job: BackgroundJobDTO }>(
      `${TASKS_BASE_PATH}/${encodeURIComponent(jobId)}`,
    );
    return res?.job ?? null;
  } catch (err) {
    if (err instanceof ApiClientError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

export async function cancelTask(jobId: string): Promise<TaskActionResponse | null> {
  const { t } = useAdminI18n();
  try {
    const res = await mutateJson<TaskActionResponse>(
      "POST",
      `${TASKS_BASE_PATH}/${encodeURIComponent(jobId)}/cancel`,
    );
    toast.success(t("adminTasks.cancelledToast"));
    await refreshTaskSummary(true);
    return res;
  } catch (err) {
    toastApiError(err, t("adminTasks.actionFailed"));
    return null;
  }
}

export async function retryTask(jobId: string): Promise<TaskActionResponse | null> {
  const { t } = useAdminI18n();
  try {
    const res = await mutateJson<TaskActionResponse>(
      "POST",
      `${TASKS_BASE_PATH}/${encodeURIComponent(jobId)}/retry`,
    );
    toast.success(t("adminTasks.retriedToast"));
    await refreshTaskSummary(true);
    scheduleFollowupRefreshIfIdle();
    return res;
  } catch (err) {
    toastApiError(err, t("adminTasks.actionFailed"));
    return null;
  }
}

export async function runTaskNow(jobId: string): Promise<TaskActionResponse | null> {
  const { t } = useAdminI18n();
  try {
    const res = await mutateJson<TaskActionResponse>(
      "POST",
      `${TASKS_BASE_PATH}/${encodeURIComponent(jobId)}/run-now`,
    );
    toast.info(t("adminTasks.runNowToast"));
    await refreshTaskSummary(true);
    scheduleFollowupRefreshIfIdle();
    return res;
  } catch (err) {
    toastApiError(err, t("adminTasks.actionFailed"));
    return null;
  }
}

export async function clearTaskHistory(): Promise<number> {
  const { t } = useAdminI18n();
  try {
    const res = await mutateJson<TaskHistoryClearResponse>("DELETE", `${TASKS_BASE_PATH}/history`);
    toast.success(t("adminTasks.historyClearedToast", { count: res.deleted }));
    await refreshTaskSummary(true);
    return res.deleted;
  } catch (err) {
    toastApiError(err, t("adminTasks.actionFailed"));
    return 0;
  }
}

interface RerenderActionResponse {
  readonly queued?: boolean;
  readonly processed?: number;
  readonly failed?: number;
  readonly remaining?: number;
}

const MAX_SYNC_RERENDER_BATCHES = 200;

export async function triggerCacheNoticeAction(notice: CacheNoticeDTO): Promise<boolean> {
  if (!notice.action) return false;
  const endpoint = notice.action.endpoint?.trim() ?? "";
  if (!endpoint.startsWith("/api/") || endpoint.startsWith("//")) return false;
  const method = notice.action.method === "DELETE" ? "DELETE" : "POST";
  const { t } = useAdminI18n();
  try {
    if (notice.action.kind === "rerender") {
      const first = await mutateJson<RerenderActionResponse>(method, endpoint, notice.action.body);
      if (first?.queued === true) {
        toast.info(t("adminTasks.rerenderQueuedToast"));
      } else {
        let totalProcessed = Number(first?.processed ?? 0);
        let totalFailed = Number(first?.failed ?? 0);
        let remaining = Number(first?.remaining ?? 0);
        let lastProcessed = totalProcessed;
        let batches = 1;

        while (remaining > 0 && lastProcessed > 0 && batches < MAX_SYNC_RERENDER_BATCHES) {
          const next = await mutateJson<RerenderActionResponse>(
            method,
            endpoint,
            notice.action.body,
          );
          lastProcessed = Number(next?.processed ?? 0);
          totalProcessed += lastProcessed;
          totalFailed += Number(next?.failed ?? 0);
          remaining = Number(next?.remaining ?? 0);
          batches += 1;
        }

        if (totalFailed > 0) {
          toast.error(
            t("adminTasks.rerenderPartialToast", {
              completed: totalProcessed,
              failed: totalFailed,
            }),
          );
        } else if (totalProcessed > 0) {
          toast.success(t("adminTasks.rerenderDoneToast", { count: totalProcessed }));
        } else {
          toast.info(t("adminTasks.cacheEmptyTitle"));
        }
      }
    } else {
      await mutateJson(method, endpoint, notice.action.body);
      if (notice.action.kind === "run-now") {
        toast.info(t("adminTasks.runNowToast"));
      }
    }
    await refreshTaskSummary(true);
    scheduleFollowupRefreshIfIdle();
    return true;
  } catch (err) {
    toastApiError(err, t("adminTasks.actionFailed"));
    return false;
  }
}

export function isTaskFailureDismissed(job: Pick<BackgroundJobDTO, "id" | "meta">): boolean {
  if (taskSummaryState.dismissedFailureIds.includes(job.id)) return true;
  return typeof job.meta?.dismissedAt === "string" && job.meta.dismissedAt.trim().length > 0;
}

export async function dismissTaskFailure(jobId: string): Promise<TaskActionResponse | null> {
  if (!taskSummaryState.dismissedFailureIds.includes(jobId)) {
    const next = [...taskSummaryState.dismissedFailureIds, jobId].slice(-MAX_DISMISSED_FAILURE_IDS);
    taskSummaryState.dismissedFailureIds = next;
    saveDismissedFailureIds(next);
  }
  try {
    const res = await mutateJson<TaskActionResponse>(
      "POST",
      `${TASKS_BASE_PATH}/${encodeURIComponent(jobId)}/dismiss`,
    );
    void refreshTaskSummary(true);
    return res;
  } catch {
    // Keep optimistic local dismissal even on older servers without /dismiss.
    return null;
  }
}

export async function getTaskRetentionPolicy(): Promise<TaskRetentionPolicy> {
  const res = await apiRequest<TaskRetentionResponse>(`${TASKS_BASE_PATH}/retention`);
  return res.policy;
}

export async function updateTaskRetentionPolicy(
  policy: TaskRetentionPolicy,
): Promise<TaskRetentionUpdateResponse | null> {
  const { t } = useAdminI18n();
  try {
    const res = await mutateJson<TaskRetentionUpdateResponse>(
      "PUT",
      `${TASKS_BASE_PATH}/retention`,
      policy,
    );
    if (res.pruned > 0) {
      toast.success(t("adminTasks.retentionSavedPrunedToast", { count: res.pruned }));
    } else {
      toast.success(t("adminTasks.retentionSavedToast"));
    }
    await refreshTaskSummary(true);
    return res;
  } catch (err) {
    toastApiError(err, t("adminTasks.actionFailed"));
    return null;
  }
}

export function formatRemainingSeconds(runAfter: string | null | undefined, nowMs: number): number {
  if (!runAfter) return 0;
  const target = Date.parse(runAfter);
  if (!Number.isFinite(target)) return 0;
  return Math.max(0, Math.ceil((target - nowMs) / 1000));
}

export function clearTasksState(): void {
  summarySeq += 1;
  inflightSummary = null;
  consecutivePollErrors = 0;
  liveWatchers = 0;
  serverClockOffsetMs = 0;
  dueBoundaryFired.clear();
  stopPolling();
  clearFollowupTimer();
  if (mutationRefreshTimer !== null) {
    clearTimeout(mutationRefreshTimer);
    mutationRefreshTimer = null;
  }
  stopCountdownTimer();
  taskSummaryState.activeJobs = [];
  taskSummaryState.recentFailures = [];
  taskSummaryState.cacheNotices = [];
  taskSummaryState.serverTime = "";
  taskSummaryState.loaded = false;
  taskSummaryState.loading = false;
  taskSummaryState.minimized = false;
  taskSummaryState.dismissedFailureIds = [];
}

export function resetTasksStateForTest(): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(DISMISSED_FAILURES_STORAGE_KEY);
    } catch {
      // Ignore storage errors in restricted environments.
    }
  }
  clearTasksState();
}
