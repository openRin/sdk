import { describe, expect, test } from "bun:test";
import type { AdminTranslateFn } from "@openrin/admin-runtime";
import type { BackgroundJobDTO } from "@openrin/contracts";
import type { Ref } from "vue";
import {
  buildActiveJobSig,
  canCancelTask,
  canRetryTask,
  formatJobCompactTime,
  formatJobTimestamp,
  hasTaskRowActions,
  isSameLiveJob,
  isScheduledTaskDue,
  jobDisplayTitle,
  jobPrimaryTimestamp,
  translateTaskError,
  translateTaskText,
} from "../admin/tasks-helpers.ts";

describe("tasks popover i18n and retry helpers", () => {
  const dict: Record<string, string> = {
    "adminSettings.mirrorNoticeStaleTitle": "静态页面缓存待刷新",
    "adminEntries.staleRendersTitle": "有 {{count}} 篇内容使用旧版渲染引擎生成",
    "adminSettings.mirrorTaskFull": "全量刷新静态缓存",
    "adminTasks.errSuperseded": "已被新任务替代",
    "adminTasks.errCancelledByUser": "已由用户取消",
    "adminTasks.errTimedOut": "任务超时或被中断",
  };
  const t = ((key: string, params?: Record<string, string | number>) => {
    let val = dict[key];
    if (!val) return key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        val = val.replaceAll(`{{${k}}}`, String(v));
      }
    }
    return val;
  }) as unknown as AdminTranslateFn;

  test("translateTaskText translates dot-keys with interpolation params and falls back for plain text", () => {
    expect(translateTaskText("adminSettings.mirrorNoticeStaleTitle", t)).toBe("静态页面缓存待刷新");
    expect(translateTaskText("adminEntries.staleRendersTitle", t, { count: 3 })).toBe(
      "有 3 篇内容使用旧版渲染引擎生成",
    );
    expect(translateTaskText("Custom third-party notice", t)).toBe("Custom third-party notice");
    expect(translateTaskText("unknown.missingKey", t)).toBe("unknown.missingKey");
    expect(translateTaskText("", t)).toBe("");
  });

  test("translateTaskError maps both i18n keys and legacy English DB messages", () => {
    expect(translateTaskError("adminTasks.errSuperseded", t)).toBe("已被新任务替代");
    expect(translateTaskError("Superseded by newer job", t)).toBe("已被新任务替代");
    expect(translateTaskError("adminTasks.errCancelledByUser", t)).toBe("已由用户取消");
    expect(translateTaskError("Cancelled by user", t)).toBe("已由用户取消");
    expect(translateTaskError("adminTasks.errTimedOut", t)).toBe("任务超时或被中断");
    expect(translateTaskError("Task timed out or was interrupted", t)).toBe("任务超时或被中断");
    expect(translateTaskError("Network timeout", t)).toBe("Network timeout");
    expect(translateTaskError("", t)).toBe("");
  });

  test("canRetryTask strictly allows only non-dismissed retryable failed jobs", () => {
    expect(canRetryTask({ retryable: true, status: "failed", meta: {} })).toBe(true);
    expect(canRetryTask({ retryable: true, status: "failed", meta: {} }, true)).toBe(false);
    expect(
      canRetryTask({
        retryable: true,
        status: "failed",
        meta: { dismissedAt: "2026-12-23T10:00:00.000Z" },
      }),
    ).toBe(false);
    expect(canRetryTask({ retryable: false, status: "failed", meta: {} })).toBe(false);
    expect(canRetryTask({ retryable: true, status: "cancelled", meta: {} })).toBe(false);
    expect(canRetryTask({ retryable: true, status: "completed", meta: {} })).toBe(false);
    expect(canRetryTask({ retryable: true, status: "running", meta: {} })).toBe(false);
    expect(canRetryTask({ retryable: true, status: "scheduled", meta: {} })).toBe(false);
    expect(hasTaskRowActions({ retryable: true, status: "failed", meta: {} }, false, true)).toBe(
      false,
    );
    expect(
      hasTaskRowActions(
        { retryable: true, status: "failed", meta: { dismissedAt: "2026-12-23T10:00:00.000Z" } },
        false,
        false,
      ),
    ).toBe(false);
  });

  test("jobPrimaryTimestamp and compact/full timestamp formatters pick the right time", () => {
    expect(
      jobPrimaryTimestamp({
        status: "completed",
        createdAt: "2026-12-23T01:00:00.000Z",
        startedAt: "2026-12-23T01:00:05.000Z",
        finishedAt: "2026-12-23T01:00:10.000Z",
      }),
    ).toBe("2026-12-23T01:00:10.000Z");
    expect(
      jobPrimaryTimestamp({
        status: "running",
        createdAt: "2026-12-23T01:00:00.000Z",
        startedAt: "2026-12-23T01:00:05.000Z",
        finishedAt: null,
      }),
    ).toBe("2026-12-23T01:00:05.000Z");
    expect(
      jobPrimaryTimestamp({
        status: "queued",
        createdAt: "2026-12-23T01:00:00.000Z",
        startedAt: null,
        finishedAt: null,
      }),
    ).toBe("2026-12-23T01:00:00.000Z");

    const nowMs = Date.parse("2026-12-23T12:00:00.000Z");
    expect(formatJobCompactTime("2026-12-23T01:02:03.000Z", nowMs)).toMatch(
      /^\d{2}-\d{2} \d{2}:\d{2}$/,
    );
    expect(formatJobCompactTime("2025-12-23T01:02:03.000Z", nowMs)).toMatch(
      /^2025-\d{2}-\d{2} \d{2}:\d{2}$/,
    );
    expect(formatJobTimestamp("2026-12-23T01:02:03.000Z", true)).toMatch(
      /^2026-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
  });

  test("jobDisplayTitle translates job title keys and falls back to type", () => {
    const job = {
      id: "j1",
      type: "mirror:sync",
      pluginId: "r2-mirror",
      title: "adminSettings.mirrorTaskFull",
      status: "running",
      phase: "full",
      permission: "site:manage",
      createdBy: null,
      dedupeKey: null,
      generation: 1,
      total: 1,
      completed: 0,
      skipped: 0,
      failed: 0,
      retryable: true,
      meta: {},
      errors: [],
      lastError: null,
      cacheScope: null,
      runAfter: null,
      startedAt: null,
      finishedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    } satisfies BackgroundJobDTO;

    expect(jobDisplayTitle(job, t)).toBe("全量刷新静态缓存");
    expect(jobDisplayTitle({ ...job, title: "" }, t)).toBe("mirror:sync");
  });

  test("use-tasks-popover gates cache tab on registered tasks:cache-panel slot, not r2-mirror", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(import.meta.dir, "../admin/use-tasks-popover.ts"), "utf8");
    expect(src).toContain('getAdminSlotItems("tasks:cache-panel").length > 0');
    expect(src).not.toContain('isModuleEnabled("r2-mirror")');
  });

  test("canCancelTask, hasTaskRowActions, isScheduledTaskDue, and runAfter change detection", () => {
    expect(canCancelTask({ status: "scheduled" })).toBe(true);
    expect(canCancelTask({ status: "queued" })).toBe(true);
    expect(canCancelTask({ status: "running" })).toBe(true);
    expect(canCancelTask({ status: "completed" })).toBe(false);
    expect(canCancelTask({ status: "failed" })).toBe(false);
    expect(canCancelTask({ status: "cancelled" })).toBe(false);

    expect(hasTaskRowActions({ status: "queued", retryable: false, meta: {} }, false)).toBe(false);
    expect(hasTaskRowActions({ status: "running", retryable: false, meta: {} }, false)).toBe(false);
    expect(hasTaskRowActions({ status: "scheduled", retryable: true, meta: {} }, false)).toBe(true);
    expect(hasTaskRowActions({ status: "failed", retryable: true, meta: {} }, false)).toBe(true);
    expect(hasTaskRowActions({ status: "failed", retryable: false, meta: {} }, true)).toBe(true);

    const nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    expect(
      isScheduledTaskDue({ status: "scheduled", runAfter: "2026-12-24T11:59:59.000Z" }, nowMs),
    ).toBe(true);
    expect(
      isScheduledTaskDue({ status: "scheduled", runAfter: "2026-12-24T12:00:00.000Z" }, nowMs),
    ).toBe(true);
    expect(
      isScheduledTaskDue({ status: "scheduled", runAfter: "2026-12-24T12:00:05.000Z" }, nowMs),
    ).toBe(false);
    expect(
      isScheduledTaskDue({ status: "running", runAfter: "2026-12-24T11:59:59.000Z" }, nowMs),
    ).toBe(false);
    expect(isScheduledTaskDue({ status: "scheduled", runAfter: null }, nowMs)).toBe(false);

    const baseJob: BackgroundJobDTO = {
      id: "j-sched",
      type: "mirror:sync",
      pluginId: "r2-mirror",
      title: "Sync",
      status: "scheduled",
      phase: "",
      permission: "site:manage",
      createdBy: null,
      dedupeKey: "mirror:deps",
      generation: 1,
      total: 1,
      completed: 0,
      skipped: 0,
      failed: 0,
      retryable: true,
      meta: {},
      errors: [],
      lastError: null,
      cacheScope: null,
      runAfter: "2026-12-24T12:00:05.000Z",
      startedAt: null,
      finishedAt: null,
      createdAt: "2026-12-24T12:00:00.000Z",
      updatedAt: "2026-12-24T12:00:00.000Z",
    };
    const rescheduled = { ...baseJob, runAfter: "2026-12-24T12:00:15.000Z" };
    expect(isSameLiveJob(baseJob, baseJob)).toBe(true);
    expect(isSameLiveJob(baseJob, rescheduled)).toBe(false);
    expect(buildActiveJobSig(baseJob)).not.toBe(buildActiveJobSig(rescheduled));
  });

  test("cancel action lives only inside TaskDetailDialog and requires confirmation", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const popoverSrc = readFileSync(
      resolve(import.meta.dir, "../admin/TaskStatusPopover.vue"),
      "utf8",
    );
    const detailSrc = readFileSync(
      resolve(import.meta.dir, "../admin/TaskDetailDialog.vue"),
      "utf8",
    );
    const hookSrc = readFileSync(resolve(import.meta.dir, "../admin/use-tasks-popover.ts"), "utf8");

    expect(popoverSrc.match(/handleCancel/g)?.length).toBe(2);
    expect(popoverSrc).toContain('@cancel="selectedJob && void handleCancel(selectedJob)"');
    expect(detailSrc).toContain('variant="danger"');
    expect(detailSrc).toContain("canCancelTask(job)");
    expect(hookSrc).toContain('t("adminTasks.cancelConfirm"');
    expect(hookSrc).toContain("confirmDialog(");
  });

  test("useTasksPopover guards stale loadList responses, reports errors, rechecks cancel state, and deduplicates watcher calls", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const Vue = await import("vue");
    const helpers = await import("../admin/tasks-helpers.ts");

    const src = readFileSync(resolve(import.meta.dir, "../admin/use-tasks-popover.ts"), "utf8");
    const js = new Bun.Transpiler({ loader: "ts" }).transformSync(src);

    const makeJob = (id: string, status: BackgroundJobDTO["status"]): BackgroundJobDTO => ({
      id,
      type: "mirror:sync",
      pluginId: "r2-mirror",
      title: `Job ${id}`,
      status,
      phase: "",
      permission: "site:manage",
      createdBy: 1,
      dedupeKey: null,
      generation: 1,
      total: 1,
      completed: 0,
      skipped: 0,
      failed: 0,
      retryable: true,
      meta: {},
      errors: [],
      lastError: null,
      cacheScope: null,
      runAfter: null,
      startedAt: null,
      finishedAt: null,
      createdAt: "2026-12-24T12:00:00.000Z",
      updatedAt: "2026-12-24T12:00:00.000Z",
    });

    const taskSummaryState = Vue.reactive({
      activeJobs: [] as BackgroundJobDTO[],
      recentFailures: [] as BackgroundJobDTO[],
      cacheNotices: [],
      serverTime: "",
      loaded: true,
      loading: false,
      minimized: false,
      dismissedFailureIds: [] as string[],
    });
    const toasts: Array<{ err: unknown; fallback: string }> = [];
    let listImpl: () => Promise<{ items: BackgroundJobDTO[]; total: number; page: number }> =
      async () => ({ items: [], total: 0, page: 1 });
    let listCalls = 0;
    let getTaskCalls = 0;
    let getTaskImpl: (id: string) => Promise<BackgroundJobDTO | null> = async () => null;
    let cancelCalls = 0;
    let confirmImpl: () => Promise<boolean> = async () => true;
    let runNowImpl: (id: string) => Promise<{ job: BackgroundJobDTO } | null> = async (id) => ({
      job: makeJob(id, "running"),
    });

    const runtime: Record<string, unknown> = {
      ...Vue,
      ...helpers,
      onBeforeUnmount: () => {},
      acquireTaskLivePolling: () => () => {},
      adminNavItems: Vue.ref([]),
      cancelTask: async (id: string) => {
        cancelCalls += 1;
        return { job: makeJob(id, "cancelled") };
      },
      clearTaskHistory: async () => 0,
      dismissTaskFailure: async () => null,
      formatRemainingSeconds: () => 0,
      getAdminSlotItems: () => [],
      getTaskById: (id: string) => {
        getTaskCalls += 1;
        return getTaskImpl(id);
      },
      getTaskRetentionPolicy: async () => ({ maxAgeDays: 7, maxCount: 200 }),
      hasAdminPermission: () => true,
      isTaskFailureDismissed: () => false,
      listTasks: () => {
        listCalls += 1;
        return listImpl();
      },
      refreshTaskSummary: async () => null,
      resolveAdminPluginMeta: (id: string) => ({ name: id }),
      retryTask: async () => null,
      runTaskNow: (id: string) => runNowImpl(id),
      sessionState: Vue.reactive({ user: { role: "admin" } }),
      taskNowMs: Vue.reactive({ value: Date.now() }),
      taskSummaryState,
      toastApiError: (err: unknown, fallback: string) => {
        toasts.push({ err, fallback });
      },
      updateTaskRetentionPolicy: async () => null,
      useAdminI18n: () => ({
        locale: Vue.ref("zh-CN"),
        t: (k: string) => k,
        tryT: (k: string) => k,
      }),
      visibleRecentFailures: Vue.computed(() => []),
      TASK_RETENTION_DEFAULTS: { maxAgeDays: 7, maxCount: 200 },
      confirmDialog: () => confirmImpl(),
    };

    const stripped = js
      .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
      .replace(/^export\s*\{[\s\S]*?\}\s*from\s+["'][^"']+["'];?\s*$/gm, "")
      .replace(/export\s+function\s+useTasksPopover/, "function useTasksPopover");

    const factory = new Function(
      ...Object.keys(runtime),
      `${stripped}\nreturn useTasksPopover;`,
    ) as (...args: unknown[]) => () => {
      popoverOpen: Ref<boolean>;
      activeTab: Ref<"tasks" | "cache">;
      items: Ref<BackgroundJobDTO[]>;
      total: Ref<number>;
      page: Ref<number>;
      loading: Ref<boolean>;
      busyJobId: Ref<string | null>;
      selectedJob: Ref<BackgroundJobDTO | null>;
      loadList: (silent?: boolean) => Promise<void>;
      handleCancel: (job: BackgroundJobDTO) => Promise<void>;
      handleRunNow: (jobId: string) => Promise<void>;
    };

    const useTasksPopover = factory(...Object.values(runtime));
    const scope = Vue.effectScope();
    const api = scope.run(() => useTasksPopover())!;

    try {
      // 1. Stale loadList response must not overwrite newer result or clear loading prematurely
      let resolveFirst!: (v: { items: BackgroundJobDTO[]; total: number; page: number }) => void;
      let resolveSecond!: (v: { items: BackgroundJobDTO[]; total: number; page: number }) => void;
      let req = 0;
      listImpl = () => {
        req += 1;
        if (req === 1) return new Promise((r) => (resolveFirst = r));
        return new Promise((r) => (resolveSecond = r));
      };
      const p1 = api.loadList(false);
      const p2 = api.loadList(false);
      resolveSecond({ items: [makeJob("fresh", "running")], total: 1, page: 1 });
      await p2;
      expect(api.items.value.map((j) => j.id)).toEqual(["fresh"]);
      expect(api.loading.value).toBe(false);

      resolveFirst({ items: [makeJob("stale", "running")], total: 9, page: 3 });
      await p1;
      expect(api.items.value.map((j) => j.id)).toEqual(["fresh"]);
      expect(api.total.value).toBe(1);

      // 2. loadList error toasts only when !silent
      listImpl = async () => {
        throw new Error("boom");
      };
      await api.loadList(true);
      expect(toasts.length).toBe(0);
      await api.loadList(false);
      expect(toasts.length).toBe(1);
      expect(toasts[0]?.fallback).toBe("adminTasks.actionFailed");
      expect(api.loading.value).toBe(false);

      // 3. handleCancel re-checks latest job state after confirmDialog resolves
      const jobToCancel = makeJob("j-cancel", "running");
      taskSummaryState.activeJobs = [jobToCancel];
      api.selectedJob.value = jobToCancel;
      confirmImpl = async () => {
        // Simulate job finishing while dialog was open
        taskSummaryState.activeJobs = [];
        api.selectedJob.value = makeJob("j-cancel", "completed");
        return true;
      };
      await api.handleCancel(jobToCancel);
      expect(cancelCalls).toBe(0);

      // 4. Watcher skips getTaskById & loadList(true) during busyJobId action and swallows non-404 rejection
      listImpl = async () => ({ items: [], total: 0, page: 1 });
      const busyJob = makeJob("j-busy", "scheduled");
      taskSummaryState.activeJobs = [busyJob];
      api.popoverOpen.value = true;
      await Vue.nextTick();
      api.selectedJob.value = busyJob;
      api.items.value = [busyJob];
      listCalls = 0;
      getTaskCalls = 0;
      let releaseRunNow!: () => void;
      runNowImpl = async (id) => {
        await new Promise<void>((r) => (releaseRunNow = r));
        return { job: makeJob(id, "completed") };
      };
      const actionPromise = api.handleRunNow("j-busy");
      expect(api.busyJobId.value).toBe("j-busy");
      taskSummaryState.activeJobs = [];
      await Vue.nextTick();
      expect(getTaskCalls).toBe(0);
      expect(listCalls).toBe(0);
      releaseRunNow();
      await actionPromise;
      expect(listCalls).toBe(1);

      // Non-404 rejection from getTaskById when NOT busy must not cause unhandled rejection
      getTaskImpl = async () => {
        throw new Error("500 server error");
      };
      const otherJob = makeJob("j-other", "running");
      taskSummaryState.activeJobs = [otherJob];
      await Vue.nextTick();
      api.selectedJob.value = otherJob;
      taskSummaryState.activeJobs = [];
      await Vue.nextTick();
      await Promise.resolve();
      expect(getTaskCalls).toBe(1);
    } finally {
      scope.stop();
    }
  });
});
