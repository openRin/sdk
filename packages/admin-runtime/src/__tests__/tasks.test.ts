import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { apiRequest } from "../lib/http.ts";
import {
  acquireTaskLivePolling,
  refreshTaskSummary,
  resetTasksStateForTest,
  taskSummaryState,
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

  test("uses X-Rin-Cache-Scope header to skip non-cache mutations while still refreshing for async tasks", async () => {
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
      if (url.includes("/notifications/") || url.includes("/mailbox/") || url.includes("/config")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json", "X-Rin-Cache-Scope": "none" },
        });
      }
      if (url.includes("/queued-202")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 202,
          headers: { "content-type": "application/json", "X-Rin-Cache-Scope": "none" },
        });
      }
      if (url.includes("/queued-header")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "X-Rin-Cache-Scope": "none",
            "X-Rin-Task-Queued": "1",
          },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json", "X-Rin-Cache-Scope": "entry:1" },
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
    await apiRequest("/api/v1/admin/plugins/notifications/config", {
      method: "PUT",
      body: JSON.stringify({ config: {} }),
    });
    expect(scheduled.length).toBe(0);

    await apiRequest("/api/v1/admin/queued-202", { method: "POST" });
    expect(scheduled.length).toBe(1);
    expect(scheduled[0]!.delay).toBe(250);

    scheduled = [];
    await apiRequest("/api/v1/admin/queued-header", { method: "POST" });
    expect(scheduled.length).toBe(1);
    expect(scheduled[0]!.delay).toBe(250);

    scheduled = [];
    await apiRequest("/api/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify({ title: "Hi" }),
    });
    expect(scheduled.length).toBe(1);
    expect(scheduled[0]!.delay).toBe(250);
  });
});
