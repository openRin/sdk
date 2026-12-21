import {
  type AdminTranslateFn,
  cancelTask,
  clearTaskHistory,
  formatRemainingSeconds,
  hasAdminPermission,
  isModuleEnabled,
  listTasks,
  refreshTaskSummary,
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
import { computed, ref, watch } from "vue";

export type TaskStatusFilter = BackgroundJobStatus | "";

export function statusBadgeTone(status: BackgroundJobStatus): RinBadgeTone {
  switch (status) {
    case "running":
      return "accent";
    case "scheduled":
    case "queued":
      return "warning";
    case "completed":
      return "success";
    case "failed":
      return "danger";
    default:
      return "muted";
  }
}

export function jobDisplayTitle(job: BackgroundJobDTO, t: AdminTranslateFn): string {
  const raw = job.title?.trim() || job.type;
  if (raw.includes(".")) {
    const translated = t(raw as Parameters<AdminTranslateFn>[0]);
    if (translated && translated !== raw) return translated;
  }
  return raw;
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

export function useTasksPage() {
  const { t } = useAdminI18n();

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
    switch (status) {
      case "scheduled":
        return t("adminTasks.statusScheduled");
      case "queued":
        return t("adminTasks.statusQueued");
      case "running":
        return t("adminTasks.statusRunning");
      case "completed":
        return t("adminTasks.statusCompleted");
      case "failed":
        return t("adminTasks.statusFailed");
      default:
        return t("adminTasks.statusCancelled");
    }
  }

  function scheduledText(runAfter: string | null | undefined): string {
    const secs = formatRemainingSeconds(runAfter, taskNowMs.value);
    return secs > 0
      ? t("adminTasks.scheduledIn", { seconds: secs })
      : t("adminTasks.scheduledSoon");
  }

  async function loadList() {
    loading.value = true;
    try {
      const res = await listTasks({
        status: statusFilter.value,
        page: page.value,
        pageSize,
      });
      items.value = res.items;
      total.value = res.total;
      page.value = res.page;
    } finally {
      loading.value = false;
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
    () => taskSummaryState.activeJobs.length,
    () => {
      if (activeTab.value === "tasks" && page.value === 1) {
        void loadList();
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
