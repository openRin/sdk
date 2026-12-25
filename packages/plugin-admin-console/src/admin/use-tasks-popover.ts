import {
  acquireTaskLivePolling,
  adminNavItems,
  cancelTask,
  clearTaskHistory,
  dismissTaskFailure,
  formatRemainingSeconds,
  getAdminSlotItems,
  getTaskById,
  getTaskRetentionPolicy,
  hasAdminPermission,
  isTaskFailureDismissed,
  listTasks,
  refreshTaskSummary,
  resolveAdminPluginMeta,
  retryTask,
  runTaskNow,
  sessionState,
  taskNowMs,
  taskSummaryState,
  toastApiError,
  updateTaskRetentionPolicy,
  useAdminI18n,
  visibleRecentFailures,
} from "@openrin/admin-runtime";
import {
  type BackgroundJobDTO,
  type BackgroundJobStatus,
  TASK_RETENTION_DEFAULTS,
  type TaskRetentionPolicy,
} from "@openrin/contracts";
import { confirmDialog } from "@openrin/ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  buildActiveJobSig,
  canCancelTask,
  isActiveTaskStatus,
  isSameLiveJob,
  jobDisplayTitle,
  type TaskStatusFilter,
} from "./tasks-helpers.ts";

export {
  canCancelTask,
  canRetryTask,
  extractJobPaths,
  extractJobReason,
  extractJobSummary,
  formatJobCompactTime,
  formatJobDuration,
  formatJobTimestamp,
  hasTaskRowActions,
  isActiveTaskStatus,
  isScheduledTaskDue,
  jobDisplayTitle,
  jobPrimaryTimestamp,
  jobProgressPercent,
  statusBadgeTone,
  type TaskStatusFilter,
  translateJobPhase,
  translateTaskError,
  translateTaskText,
} from "./tasks-helpers.ts";

export function useTasksPopover() {
  const { locale, t, tryT } = useAdminI18n();
  const popoverOpen = ref(false);
  const activeTab = ref<"tasks" | "cache">("tasks");
  const statusFilter = ref<TaskStatusFilter>("");
  const page = ref(1);
  const pageSize = 10;
  const total = ref(0);
  const items = ref<BackgroundJobDTO[]>([]);
  const loading = ref(false);
  const busyJobId = ref<string | null>(null);
  const selectedJob = ref<BackgroundJobDTO | null>(null);
  const confirmingAction = ref(false);
  const retentionOpen = ref(false);
  const retentionLoading = ref(false);
  const retentionSaving = ref(false);
  const retentionPolicy = ref<TaskRetentionPolicy>({ ...TASK_RETENTION_DEFAULTS });

  const dismissibleFailureIdSet = computed(
    () => new Set(visibleRecentFailures.value.map((j) => j.id)),
  );
  function isDismissibleFailure(jobId: string): boolean {
    return dismissibleFailureIdSet.value.has(jobId);
  }
  function isDismissedFailure(job: Pick<BackgroundJobDTO, "id" | "meta">): boolean {
    return isTaskFailureDismissed(job);
  }
  function handleDismissFailure(jobId: string): void {
    const dismissedAt = new Date().toISOString();
    items.value = items.value.map((j) =>
      j.id === jobId ? { ...j, retryable: false, meta: { ...j.meta, dismissedAt } } : j,
    );
    if (selectedJob.value?.id === jobId) {
      selectedJob.value = {
        ...selectedJob.value,
        retryable: false,
        meta: { ...selectedJob.value.meta, dismissedAt },
      };
    }
    void dismissTaskFailure(jobId);
  }
  async function openRetentionDialog(): Promise<void> {
    retentionOpen.value = true;
    retentionLoading.value = true;
    try {
      retentionPolicy.value = await getTaskRetentionPolicy();
    } catch {
      // Keep current/default policy if fetch fails temporarily.
    } finally {
      retentionLoading.value = false;
    }
  }
  async function handleSaveRetention(next: TaskRetentionPolicy): Promise<void> {
    retentionSaving.value = true;
    try {
      const res = await updateTaskRetentionPolicy(next);
      if (!res) return;
      retentionPolicy.value = res.policy;
      retentionOpen.value = false;
      page.value = 1;
      await loadList();
    } finally {
      retentionSaving.value = false;
    }
  }
  function pluginAdminRoute(pluginId: string): string | null {
    return adminNavItems.value.find((item) => item.pluginId === pluginId)?.to ?? null;
  }

  let releaseLivePolling: (() => void) | null = null;
  let prevActiveIds = new Set(taskSummaryState.activeJobs.map((j) => j.id));
  let listSeq = 0;

  function stopLivePolling() {
    releaseLivePolling?.();
    releaseLivePolling = null;
  }

  onBeforeUnmount(() => {
    stopLivePolling();
  });

  function pluginDisplayName(pluginId: string): string {
    return resolveAdminPluginMeta(pluginId, locale.value, tryT).name;
  }

  const canManageTasks = computed(
    () => sessionState.user?.role === "admin" || hasAdminPermission("site:manage"),
  );
  const canManageCache = canManageTasks;
  const showCacheTab = computed(
    () =>
      canManageCache.value &&
      (taskSummaryState.cacheNotices.length > 0 ||
        getAdminSlotItems("tasks:cache-panel").length > 0),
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

  const statusOptions = computed<Array<{ value: TaskStatusFilter; label: string }>>(() => [
    { value: "", label: t("adminTasks.filterAllStatuses") },
    { value: "running", label: t("adminTasks.statusRunning") },
    { value: "scheduled", label: t("adminTasks.statusScheduled") },
    { value: "queued", label: t("adminTasks.statusQueued") },
    { value: "failed", label: t("adminTasks.statusFailed") },
    { value: "completed", label: t("adminTasks.statusCompleted") },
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
    const seq = ++listSeq;
    if (!silent) loading.value = true;
    try {
      const res = await listTasks({ status: statusFilter.value, page: page.value, pageSize });
      if (seq !== listSeq) return;
      items.value = res.items;
      total.value = res.total;
      page.value = res.page;
      if (selectedJob.value) {
        const match = res.items.find((j) => j.id === selectedJob.value?.id);
        if (match) selectedJob.value = match;
      }
    } catch (err) {
      if (seq !== listSeq) return;
      if (!silent) {
        toastApiError(err, t("adminTasks.actionFailed"));
      }
    } finally {
      if (!silent && seq === listSeq) loading.value = false;
    }
  }

  async function refreshAll() {
    await Promise.all([refreshTaskSummary(true), loadList()]);
  }

  async function handlePageChange(nextPage: number) {
    page.value = nextPage;
    await loadList();
  }

  async function runJobAction(jobId: string, fn: (id: string) => Promise<unknown>) {
    busyJobId.value = jobId;
    try {
      await fn(jobId);
      await loadList();
    } finally {
      busyJobId.value = null;
    }
  }

  async function handleRunNow(jobId: string) {
    await runJobAction(jobId, async (id) => {
      const res = await runTaskNow(id);
      if (res?.job && selectedJob.value?.id === id) {
        selectedJob.value = res.job;
      }
      return res;
    });
  }

  async function handleCancel(job: BackgroundJobDTO) {
    if (!canCancelTask(job)) return;
    confirmingAction.value = true;
    let ok = false;
    try {
      ok = await confirmDialog({
        title: t("adminTasks.cancel"),
        description: t("adminTasks.cancelConfirm", { title: jobDisplayTitle(job, t) }),
        confirmLabel: t("adminTasks.cancel"),
        cancelLabel: t("common.cancel"),
        tone: "danger",
      });
    } finally {
      confirmingAction.value = false;
    }
    if (!ok) return;
    const latestJob =
      taskSummaryState.activeJobs.find((j) => j.id === job.id) ??
      (selectedJob.value?.id === job.id ? selectedJob.value : null) ??
      items.value.find((j) => j.id === job.id) ??
      job;
    if (!canCancelTask(latestJob)) return;
    await runJobAction(latestJob.id, async (id) => {
      const res = await cancelTask(id);
      if (res?.job && selectedJob.value?.id === id) {
        selectedJob.value = res.job;
      }
      return res;
    });
  }

  async function handleClearHistory() {
    confirmingAction.value = true;
    let ok = false;
    try {
      ok = await confirmDialog({
        title: t("adminTasks.clearHistory"),
        description: t("adminTasks.clearHistoryConfirm"),
        confirmLabel: t("adminTasks.clearHistory"),
        cancelLabel: t("common.cancel"),
        tone: "danger",
      });
    } finally {
      confirmingAction.value = false;
    }
    if (!ok) return;
    await clearTaskHistory();
    page.value = 1;
    await loadList();
  }

  function openJobDetails(job: BackgroundJobDTO) {
    selectedJob.value = job;
  }

  watch(popoverOpen, (open) => {
    if (open) {
      if (!releaseLivePolling) releaseLivePolling = acquireTaskLivePolling();
      if (
        taskSummaryState.activeJobs.length === 0 &&
        taskSummaryState.cacheNotices.length > 0 &&
        showCacheTab.value
      ) {
        activeTab.value = "cache";
      }
      void refreshAll();
    } else {
      stopLivePolling();
    }
  });

  watch(activeTab, (tab) => {
    if (popoverOpen.value && tab === "tasks") {
      void loadList(true);
    }
  });

  watch(statusFilter, () => {
    page.value = 1;
    if (popoverOpen.value) void loadList();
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
        if (liveSelected) {
          selectedJob.value = liveSelected;
        } else if (
          isActiveTaskStatus(selectedJob.value.status) &&
          busyJobId.value !== selectedJob.value.id
        ) {
          const targetId = selectedJob.value.id;
          void getTaskById(targetId)
            .then((fresh) => {
              if (fresh && selectedJob.value?.id === targetId) {
                selectedJob.value = fresh;
              }
            })
            .catch(() => {
              // Keep existing selectedJob state intact on transient fetch errors.
            });
        }
      }
      const currentIds = new Set(activeMap.keys());
      const disappeared = [...prevActiveIds].some((id) => !currentIds.has(id));
      const hasStaleActiveRow = items.value.some(
        (row) => isActiveTaskStatus(row.status) && !activeMap.has(row.id),
      );
      const existingIds = new Set(items.value.map((j) => j.id));
      const hasMissingNew =
        popoverOpen.value &&
        activeTab.value === "tasks" &&
        page.value === 1 &&
        taskSummaryState.activeJobs.some(
          (job) =>
            !existingIds.has(job.id) && (!statusFilter.value || statusFilter.value === job.status),
        );
      prevActiveIds = currentIds;
      if (
        (disappeared || hasStaleActiveRow || hasMissingNew) &&
        popoverOpen.value &&
        activeTab.value === "tasks" &&
        busyJobId.value === null
      ) {
        void loadList(true);
      }
    },
  );

  return {
    t,
    popoverOpen,
    activeTab,
    statusFilter,
    page,
    pageSize,
    total,
    items,
    loading,
    busyJobId,
    selectedJob,
    confirmingAction,
    retentionOpen,
    retentionLoading,
    retentionSaving,
    retentionPolicy,
    canManageTasks,
    showCacheTab,
    tabOptions,
    statusOptions,
    pluginDisplayName,
    pluginAdminRoute,
    isDismissibleFailure,
    isDismissedFailure,
    handleDismissFailure,
    openRetentionDialog,
    handleSaveRetention,
    statusLabel,
    scheduledText,
    loadList,
    refreshAll,
    handlePageChange,
    handleRunNow,
    handleCancel,
    handleRetry: (id: string) => runJobAction(id, retryTask),
    handleClearHistory,
    openJobDetails,
  };
}
