import {
  type AdminTranslateFn,
  acquireTaskLivePolling,
  cancelTask,
  clearTaskHistory,
  formatRemainingSeconds,
  hasAdminPermission,
  isModuleEnabled,
  listTasks,
  refreshTaskSummary,
  resolveAdminPluginMeta,
  retryTask,
  runTaskNow,
  sessionState,
  taskNowMs,
  taskSummaryState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import type { BackgroundJobDTO, BackgroundJobStatus } from "@openrin/contracts";
import type { RinBadgeTone } from "@openrin/ui";
import { confirmDialog } from "@openrin/ui";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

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

function buildActiveJobSig(j: BackgroundJobDTO): string {
  return `${j.id}:${j.status}:${j.completed}:${j.skipped}:${j.failed}:${j.total}:${j.phase}:${j.updatedAt}`;
}

function isSameLiveJob(a: BackgroundJobDTO, b: BackgroundJobDTO): boolean {
  return (
    a.updatedAt === b.updatedAt &&
    a.completed === b.completed &&
    a.skipped === b.skipped &&
    a.failed === b.failed &&
    a.status === b.status &&
    a.total === b.total &&
    a.phase === b.phase
  );
}

export function useTasksPage() {
  const { locale, t, tryT } = useAdminI18n();
  let releaseLivePolling: (() => void) | null = null;
  let prevActiveIds = new Set(taskSummaryState.activeJobs.map((j) => j.id));

  onMounted(() => {
    releaseLivePolling = acquireTaskLivePolling();
  });

  onBeforeUnmount(() => {
    releaseLivePolling?.();
    releaseLivePolling = null;
  });

  function pluginDisplayName(pluginId: string): string {
    return resolveAdminPluginMeta(pluginId, locale.value, tryT).name;
  }

  const activeTab = ref<"tasks" | "cache">("tasks");
  const statusFilter = ref<TaskStatusFilter>("");
  const page = ref(1);
  const pageSize = 20;
  const total = ref(0);
  const items = ref<BackgroundJobDTO[]>([]);
  const loading = ref(false);
  const busyJobId = ref<string | null>(null);
  const selectedJob = ref<BackgroundJobDTO | null>(null);

  const canManageCache = computed(
    () => sessionState.user?.role === "admin" || hasAdminPermission("site:manage"),
  );
  const showCacheTab = computed(
    () =>
      canManageCache.value &&
      (taskSummaryState.cacheNotices.length > 0 || isModuleEnabled("r2-mirror")),
  );
  const tabOptions = computed(() => [
    {
      value: "tasks",
      label: t("adminTasks.tabTasks"),
      count: taskSummaryState.activeJobs.length || undefined,
    },
    ...(showCacheTab.value
      ? [
          {
            value: "cache",
            label: t("adminTasks.tabCache"),
            count: taskSummaryState.cacheNotices.length || undefined,
          },
        ]
      : []),
  ]);

  const statusOptions = computed(() => [
    { value: "", label: t("adminTasks.filterAllStatuses") },
    { value: "scheduled", label: t("adminTasks.statusScheduled") },
    { value: "queued", label: t("adminTasks.statusQueued") },
    { value: "running", label: t("adminTasks.statusRunning") },
    { value: "completed", label: t("adminTasks.statusCompleted") },
    { value: "failed", label: t("adminTasks.statusFailed") },
    { value: "cancelled", label: t("adminTasks.statusCancelled") },
  ]);

  function statusLabel(status: BackgroundJobStatus): string {
    const map: Record<BackgroundJobStatus, string> = {
      scheduled: t("adminTasks.statusScheduled"),
      queued: t("adminTasks.statusQueued"),
      running: t("adminTasks.statusRunning"),
      completed: t("adminTasks.statusCompleted"),
      failed: t("adminTasks.statusFailed"),
      cancelled: t("adminTasks.statusCancelled"),
    };
    return map[status] ?? map.cancelled;
  }

  function scheduledText(runAfter: string | null | undefined): string {
    const secs = formatRemainingSeconds(runAfter, taskNowMs.value);
    return secs > 0
      ? t("adminTasks.scheduledIn", { seconds: secs })
      : t("adminTasks.scheduledSoon");
  }

  async function loadList(silent = false) {
    if (!silent) loading.value = true;
    try {
      const res = await listTasks({
        status: statusFilter.value,
        page: page.value,
        pageSize,
      });
      items.value = res.items;
      total.value = res.total;
      page.value = res.page;
      if (selectedJob.value) {
        const match = res.items.find((j) => j.id === selectedJob.value?.id);
        if (match) selectedJob.value = match;
      }
    } finally {
      if (!silent) loading.value = false;
    }
  }

  async function refreshAll() {
    await Promise.all([refreshTaskSummary(true), loadList()]);
  }

  async function handlePageChange(nextPage: number) {
    page.value = nextPage;
    await loadList();
  }

  async function handleRunNow(jobId: string) {
    busyJobId.value = jobId;
    try {
      await runTaskNow(jobId);
      await loadList();
    } finally {
      busyJobId.value = null;
    }
  }

  async function handleCancel(jobId: string) {
    busyJobId.value = jobId;
    try {
      await cancelTask(jobId);
      await loadList();
    } finally {
      busyJobId.value = null;
    }
  }

  async function handleRetry(jobId: string) {
    busyJobId.value = jobId;
    try {
      await retryTask(jobId);
      await loadList();
    } finally {
      busyJobId.value = null;
    }
  }

  async function handleClearHistory() {
    const ok = await confirmDialog({
      title: t("adminTasks.clearHistory"),
      description: t("adminTasks.clearHistoryConfirm"),
      confirmLabel: t("adminTasks.clearHistory"),
      tone: "danger",
    });
    if (!ok) return;
    await clearTaskHistory();
    page.value = 1;
    await loadList();
  }

  watch(statusFilter, () => {
    page.value = 1;
    void loadList();
  });

  watch(
    [
      () => taskSummaryState.activeJobs.map(buildActiveJobSig).join("|"),
      () => taskSummaryState.recentFailures.map((j) => j.id).join(","),
    ],
    () => {
      const activeMap = new Map(taskSummaryState.activeJobs.map((j) => [j.id, j]));
      let patched = false;
      const nextItems = items.value.map((row) => {
        const live = activeMap.get(row.id);
        if (!live || isSameLiveJob(live, row)) return row;
        patched = true;
        return live;
      });
      if (patched) items.value = nextItems;
      if (selectedJob.value) {
        const liveSelected = activeMap.get(selectedJob.value.id);
        if (liveSelected) selectedJob.value = liveSelected;
      }

      const currentIds = new Set(activeMap.keys());
      const disappeared = [...prevActiveIds].some((id) => !currentIds.has(id));
      const existingIds = new Set(items.value.map((j) => j.id));
      const hasMissingNew =
        activeTab.value === "tasks" &&
        page.value === 1 &&
        taskSummaryState.activeJobs.some(
          (job) =>
            !existingIds.has(job.id) && (!statusFilter.value || statusFilter.value === job.status),
        );
      prevActiveIds = currentIds;
      if ((disappeared || hasMissingNew) && activeTab.value === "tasks") {
        void loadList(true);
      }
    },
  );

  return {
    t,
    activeTab,
    statusFilter,
    page,
    pageSize,
    total,
    items,
    loading,
    busyJobId,
    selectedJob,
    showCacheTab,
    tabOptions,
    statusOptions,
    pluginDisplayName,
    statusLabel,
    scheduledText,
    loadList,
    refreshAll,
    handlePageChange,
    handleRunNow,
    handleCancel,
    handleRetry,
    handleClearHistory,
  };
}
