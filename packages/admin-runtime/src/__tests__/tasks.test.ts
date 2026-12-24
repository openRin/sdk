import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { apiRequest } from "../lib/http.ts";
import {
  acquireTaskLivePolling,
  dismissTaskFailure,
  formatRemainingSeconds,
  getTaskById,
  getTaskRetentionPolicy,
  isTaskFailureDismissed,
  refreshTaskSummary,
  resetTasksStateForTest,
  taskNowMs,
  taskSummaryState,
  triggerCacheNoticeAction,
  updateTaskRetentionPolicy,
} from "../lib/tasks.ts";

describe("admin-runtime task polling resilience", () => {
  const origFetch = globalThis.fetch;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  let scheduled: Array<{ id: number; delay: number; fn: () => void; cleared: boolean }> = [];
  let nextTimerId = 1;

  beforeEach(() => {
    resetTasksStateForTest();
    scheduled = [];
    nextTimerId = 1;
    globalThis.setTimeout = ((fn: () => void, delay?: number) => {
      const id = nextTimerId++;
      scheduled.push({ id, delay: Number(delay ?? 0), fn, cleared: false });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
      const entry = scheduled.find((t) => t.id === (id as unknown as number));
      if (entry) entry.cleared = true;
    }) as typeof clearTimeout;
  });

  afterEach(() => {
    resetTasksStateForTest();
    globalThis.fetch = origFetch;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  });

  test("acquireTaskLivePolling schedules idle polling and stops after release when idle", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          activeJobs: [],
          recentFailures: [],
          cacheNotices: [],
          serverTime: "2026-01-01T00:00:00.000Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const release = acquireTaskLivePolling();
    const idleTimer = scheduled.find((t) => !t.cleared);
    expect(idleTimer?.delay).toBe(4000);

    await refreshTaskSummary(true);
    const afterRefresh = scheduled.filter((t) => !t.cleared);
    expect(afterRefresh.length).toBe(1);
    expect(afterRefresh[0]!.delay).toBe(4000);

    release();
    expect(scheduled.filter((t) => !t.cleared).length).toBe(0);
  });

  test("backs off on transient summary fetch errors instead of stopping immediately", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            activeJobs: [
              {
                id: "job-1",
                type: "mirror:sync",
                pluginId: "r2-mirror",
                title: "Full sync",
                status: "running",
                phase: "full",
                permission: "site:manage",
                createdBy: 1,
                dedupeKey: "mirror:full",
                generation: 1,
                total: 10,
                completed: 2,
                skipped: 0,
                failed: 0,
                retryable: true,
                meta: {},
                errors: [],
                lastError: null,
                cacheScope: null,
                runAfter: null,
                startedAt: "2026-01-01T00:00:00.000Z",
                finishedAt: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:01.000Z",
              },
            ],
            recentFailures: [],
            cacheNotices: [],
            serverTime: "2026-01-01T00:00:01.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error("Network flake");
    }) as unknown as typeof fetch;

    await refreshTaskSummary(true);
    expect(taskSummaryState.activeJobs.length).toBe(1);
    expect(scheduled.filter((t) => !t.cleared)[0]?.delay).toBe(1800);

    await refreshTaskSummary(true);
    expect(scheduled.filter((t) => !t.cleared)[0]?.delay).toBe(3600);

    for (let i = 0; i < 4; i += 1) {
      await refreshTaskSummary(true);
    }
    expect(scheduled.filter((t) => !t.cleared).length).toBe(0);
  });

  test("refreshes task summary only on 202 or X-Rin-Task-Queued: 1 responses", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/summary")) {
        return new Response(
          JSON.stringify({
            activeJobs: [],
            recentFailures: [],
            cacheNotices: [],
            serverTime: "2026-01-01T00:00:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/queued-202")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 202,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/queued-header")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "X-Rin-Task-Queued": "1",
          },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await refreshTaskSummary(true);
    scheduled = [];

    await apiRequest("/api/v1/admin/notifications/channels/1", {
      method: "PUT",
      body: JSON.stringify({ name: "Mail" }),
    });
    await apiRequest("/api/v1/admin/mailbox/mailboxes", {
      method: "POST",
      body: JSON.stringify({ address: "hi@example.com" }),
    });
    await apiRequest("/api/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify({ title: "Hi" }),
    });
    expect(scheduled.length).toBe(0);

    await apiRequest("/api/v1/admin/queued-202", { method: "POST" });
    expect(scheduled.length).toBe(1);
    expect(scheduled[0]!.delay).toBe(250);

    scheduled = [];
    await apiRequest("/api/v1/admin/queued-header", { method: "POST" });
    expect(scheduled.length).toBe(1);
    expect(scheduled[0]!.delay).toBe(250);
  });

  test("triggerCacheNoticeAction sends one request when rerender is queued", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/summary")) {
        return new Response(
          JSON.stringify({
            activeJobs: [],
            recentFailures: [],
            cacheNotices: [],
            serverTime: "2026-01-01T00:00:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ queued: true, total: 22, remaining: 22 }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const ok = await triggerCacheNoticeAction({
      id: "entries:stale-renders",
      pluginId: "entries",
      tone: "warning",
      title: "adminEntries.staleRendersTitle",
      description: "adminEntries.staleRendersDesc",
      detailTab: "cache",
      action: {
        label: "adminEntries.staleRendersAction",
        endpoint: "/api/v1/admin/entries/stale-renders/rerender?background=1",
        method: "POST",
        kind: "rerender",
      },
    });

    expect(ok).toBe(true);
    const rerenderCalls = calls.filter((u) => u.includes("/stale-renders/rerender"));
    expect(rerenderCalls.length).toBe(1);
    expect(calls.some((u) => u.includes("/summary"))).toBe(true);
  });

  test("triggerCacheNoticeAction loops sync rerender batches until remaining hits 0", async () => {
    const batches = [
      { queued: false, processed: 10, failed: 0, remaining: 12 },
      { queued: false, processed: 10, failed: 0, remaining: 2 },
      { queued: false, processed: 2, failed: 0, remaining: 0 },
    ];
    let rerenderIdx = 0;
    const calls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/summary")) {
        return new Response(
          JSON.stringify({
            activeJobs: [],
            recentFailures: [],
            cacheNotices: [],
            serverTime: "2026-01-01T00:00:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const body = batches[rerenderIdx++] ?? { processed: 0, failed: 0, remaining: 0 };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const ok = await triggerCacheNoticeAction({
      id: "entries:stale-renders",
      pluginId: "entries",
      tone: "warning",
      title: "adminEntries.staleRendersTitle",
      description: "adminEntries.staleRendersDesc",
      detailTab: "cache",
      action: {
        label: "adminEntries.staleRendersAction",
        endpoint: "/api/v1/admin/entries/stale-renders/rerender?background=1",
        method: "POST",
        kind: "rerender",
      },
    });

    expect(ok).toBe(true);
    expect(rerenderIdx).toBe(3);
    expect(calls.some((u) => u.includes("/summary"))).toBe(true);
  });

  test("triggerCacheNoticeAction stops sync rerender loop when processed is 0", async () => {
    let rerenderCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/summary")) {
        return new Response(
          JSON.stringify({
            activeJobs: [],
            recentFailures: [],
            cacheNotices: [],
            serverTime: "2026-01-01T00:00:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      rerenderCalls += 1;
      return new Response(
        JSON.stringify({ queued: false, processed: 0, failed: 2, remaining: 2 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const ok = await triggerCacheNoticeAction({
      id: "entries:stale-renders",
      pluginId: "entries",
      tone: "warning",
      title: "adminEntries.staleRendersTitle",
      description: "adminEntries.staleRendersDesc",
      detailTab: "cache",
      action: {
        label: "adminEntries.staleRendersAction",
        endpoint: "/api/v1/admin/entries/stale-renders/rerender?background=1",
        method: "POST",
        kind: "rerender",
      },
    });

    expect(ok).toBe(true);
    expect(rerenderCalls).toBe(1);
  });

  test("dismissTaskFailure updates local state optimistically and calls POST /:id/dismiss", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method });
      if (url.includes("/summary")) {
        return new Response(
          JSON.stringify({
            activeJobs: [],
            recentFailures: [],
            cacheNotices: [],
            serverTime: "2026-01-01T00:00:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true, job: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    expect(isTaskFailureDismissed({ id: "job-f1", meta: {} })).toBe(false);
    expect(
      isTaskFailureDismissed({
        id: "job-f2",
        meta: { dismissedAt: "2026-12-23T10:00:00.000Z" },
      }),
    ).toBe(true);

    const p = dismissTaskFailure("job-f1");
    expect(isTaskFailureDismissed({ id: "job-f1", meta: {} })).toBe(true);
    await p;
    expect(calls.some((c) => c.url.endsWith("/tasks/job-f1/dismiss") && c.method === "POST")).toBe(
      true,
    );
  });

  test("getTaskRetentionPolicy and updateTaskRetentionPolicy call retention endpoints", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method, body: init?.body ? String(init.body) : undefined });
      if (url.endsWith("/retention") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ policy: { maxAgeDays: 14, maxCount: 500 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/retention") && init?.method === "PUT") {
        return new Response(
          JSON.stringify({ ok: true, policy: { maxAgeDays: 3, maxCount: 50 }, pruned: 12 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          activeJobs: [],
          recentFailures: [],
          cacheNotices: [],
          serverTime: "2026-01-01T00:00:00.000Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const current = await getTaskRetentionPolicy();
    expect(current).toEqual({ maxAgeDays: 14, maxCount: 500 });

    const updated = await updateTaskRetentionPolicy({ maxAgeDays: 3, maxCount: 50 });
    expect(updated).toEqual({ ok: true, policy: { maxAgeDays: 3, maxCount: 50 }, pruned: 12 });
    const putCall = calls.find((c) => c.method === "PUT");
    expect(putCall?.url.endsWith("/tasks/retention")).toBe(true);
    expect(JSON.parse(putCall?.body ?? "{}")).toEqual({ maxAgeDays: 3, maxCount: 50 });
  });

  test("aligns next poll to scheduled runAfter boundary and fast-polls briefly once due", async () => {
    const baseMs = Date.now();
    const makeScheduledJob = (runAfterMs: number) => ({
      id: "job-sched-1",
      type: "mirror:sync",
      pluginId: "r2-mirror",
      title: "Scheduled sync",
      status: "scheduled" as const,
      phase: "",
      permission: "site:manage" as const,
      createdBy: 1,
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
      runAfter: new Date(runAfterMs).toISOString(),
      startedAt: null,
      finishedAt: null,
      createdAt: new Date(baseMs - 5000).toISOString(),
      updatedAt: new Date(baseMs - 1000).toISOString(),
    });

    // 1. Future runAfter within POLL_INTERVAL_MS (500ms ahead) -> aligns to ~650ms
    let serverMs = baseMs;
    let runAfterMs = baseMs + 500;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          activeJobs: [makeScheduledJob(runAfterMs)],
          recentFailures: [],
          cacheNotices: [],
          serverTime: new Date(serverMs).toISOString(),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    await refreshTaskSummary(true);
    const alignedDelay = scheduled.filter((t) => !t.cleared)[0]?.delay ?? 0;
    expect(alignedDelay).toBeGreaterThanOrEqual(550);
    expect(alignedDelay).toBeLessThanOrEqual(750);

    // 2. Recently due (2s overdue <= 10s window) -> fast-polls at 600ms
    scheduled = [];
    serverMs = baseMs;
    runAfterMs = baseMs - 2000;
    await refreshTaskSummary(true);
    expect(scheduled.filter((t) => !t.cleared)[0]?.delay).toBe(600);

    // 3. Long overdue (15s overdue > 10s window) -> relaxes back to 1800ms
    scheduled = [];
    serverMs = baseMs;
    runAfterMs = baseMs - 15_000;
    await refreshTaskSummary(true);
    expect(scheduled.filter((t) => !t.cleared)[0]?.delay).toBe(1800);
  });

  test("aligns taskNowMs to serverTime offset so countdown matches server clock", async () => {
    const localNow = Date.now();
    const serverNow = localNow + 30_000;
    const runAfter = new Date(serverNow + 5_000).toISOString();
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          activeJobs: [],
          recentFailures: [],
          cacheNotices: [
            {
              id: "r2-mirror:scheduled:1",
              pluginId: "r2-mirror",
              tone: "info",
              title: "Scheduled",
              description: "Soon",
              detailTab: "cache",
              runAfter,
            },
          ],
          serverTime: new Date(serverNow).toISOString(),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    await refreshTaskSummary(true);
    expect(Math.abs(taskNowMs.value - serverNow)).toBeLessThan(200);
    expect(formatRemainingSeconds(runAfter, taskNowMs.value)).toBe(5);
  });

  test("getTaskById fetches single task and returns null on failure", async () => {
    let fail = false;
    const seenUrls: string[] = [];
    const job = {
      id: "job-single",
      type: "mirror:sync",
      pluginId: "r2-mirror",
      title: "Full sync",
      status: "completed" as const,
      phase: "",
      permission: "site:manage" as const,
      createdBy: 1,
      dedupeKey: "mirror:full",
      generation: 1,
      total: 10,
      completed: 10,
      skipped: 0,
      failed: 0,
      retryable: false,
      meta: {},
      errors: [],
      lastError: null,
      cacheScope: null,
      runAfter: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:02.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:02.000Z",
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seenUrls.push(String(input));
      if (fail) return new Response("Not Found", { status: 404 });
      return new Response(JSON.stringify({ job }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const fetched = await getTaskById("job-single");
    expect(fetched).toEqual(job);
    expect(seenUrls[0]?.endsWith("/api/v1/admin/tasks/job-single")).toBe(true);

    fail = true;
    expect(await getTaskById("job-single")).toBeNull();
  });
});
