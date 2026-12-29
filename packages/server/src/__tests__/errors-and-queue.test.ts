import { describe, expect, test } from "bun:test";
import type { FeatureManifest } from "@openrin/contracts";
import type { InboundEmailMessage } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "../env.ts";
import {
  computeSnapshotFingerprint,
  readServerPluginSnapshot,
} from "../host/plugin-host-snapshot.ts";
import { Router } from "../host/router.ts";
import { handleAppError, isD1QuotaError, isD1ReadOnlyOrQuotaError } from "../infra/errors.ts";
import { handleEmail, handleQueue, handleScheduled } from "../runtime.ts";

const D1_WRITE_QUOTA_MSG =
  "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.";

describe("D1 quota error detection and handling", () => {
  test("isD1QuotaError matches Cloudflare D1 quota errors and rejects unrelated errors", () => {
    expect(isD1QuotaError(new Error(D1_WRITE_QUOTA_MSG))).toBe(true);
    expect(isD1QuotaError(new Error("D1_ERROR: daily row read limit exceeded"))).toBe(true);
    expect(isD1QuotaError(new Error("D1_ERROR: database exceeded storage limit"))).toBe(true);
    expect(isD1QuotaError(new Error("D1_ERROR: no such column: foo"))).toBe(false);
    expect(isD1QuotaError(new Error("Network timeout"))).toBe(false);
    expect(isD1QuotaError(null)).toBe(false);
  });

  test("handleAppError returns localized 503 SERVICE_UNAVAILABLE for D1 quota errors", async () => {
    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.get("/boom", () => {
      throw new Error(D1_WRITE_QUOTA_MSG);
    });

    const origErr = console.error;
    console.error = () => {};
    try {
      const zhRes = await app.fetch(
        new Request("https://rin.example/boom", {
          headers: { "X-Rin-Locale": "zh-CN" },
        }),
        { DB: {} as D1Database } as RinEnv,
      );
      expect(zhRes.status).toBe(503);
      const zhBody = (await zhRes.json()) as {
        error: { code: string; message: string; messageKey: string };
      };
      expect(zhBody.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(zhBody.error.messageKey).toBe("common.d1QuotaExceeded");
      expect(zhBody.error.message).toContain("D1");

      const enRes = await app.fetch(
        new Request("https://rin.example/boom", {
          headers: { "Accept-Language": "en-US" },
        }),
        { DB: {} as D1Database } as RinEnv,
      );
      expect(enRes.status).toBe(503);
      const enBody = (await enRes.json()) as {
        error: { code: string; message: string; messageKey: string };
      };
      expect(enBody.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(enBody.error.messageKey).toBe("common.d1QuotaExceeded");
      expect(enBody.error.message).toContain("midnight UTC");
    } finally {
      console.error = origErr;
    }
  });

  test("handleQueue acks messages without retrying when D1 quota error occurs", async () => {
    let acked = 0;
    let retried = 0;
    const origErr = console.error;
    console.error = () => {};
    try {
      const fakeDb = {
        prepare: () => ({
          bind: function () {
            return this;
          },
          first: async () => ({
            id: "job-1",
            type: "demo:task",
            status: "queued",
            generation: 1,
          }),
          all: async () => ({ success: true, results: [], meta: {} }),
          run: async () => {
            throw new Error(D1_WRITE_QUOTA_MSG);
          },
        }),
        batch: async () => {
          throw new Error(D1_WRITE_QUOTA_MSG);
        },
      } as unknown as D1Database;

      const batch = {
        queue: "rin-demo-tasks",
        messages: [
          {
            id: "m1",
            timestamp: new Date(),
            attempts: 1,
            body: {
              type: "demo:task",
              data: {},
              _job: { id: "job-1", generation: 1 },
            },
            ack: () => {
              acked += 1;
            },
            retry: () => {
              retried += 1;
            },
          },
        ],
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<unknown>;

      const res = await handleQueue(
        batch,
        { DB: fakeDb } as RinEnv,
        { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
      );
      expect(res.invalidated).toBe(false);
      expect(acked).toBe(1);
      expect(retried).toBe(0);
    } finally {
      console.error = origErr;
    }
  });

  test("handleAppError and handleQueue treat SQLITE_READONLY errors like quota errors", async () => {
    const readonlyMsg = "SQLITE_READONLY: attempt to write a readonly database";
    expect(isD1ReadOnlyOrQuotaError(new Error(readonlyMsg))).toBe(true);

    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.get("/ro", () => {
      throw new Error(readonlyMsg);
    });

    const origErr = console.error;
    console.error = () => {};
    try {
      const res = await app.fetch(
        new Request("https://rin.example/ro", { headers: { "Accept-Language": "en-US" } }),
        { DB: {} as D1Database } as RinEnv,
      );
      expect(res.status).toBe(503);

      let acked = 0;
      let retried = 0;
      const roDb = {
        prepare: () => ({
          bind: function () {
            return this;
          },
          first: async () => ({ id: "job-ro", type: "demo:task", status: "queued", generation: 1 }),
          all: async () => ({ success: true, results: [], meta: {} }),
          run: async () => {
            throw new Error(readonlyMsg);
          },
        }),
        batch: async () => {
          throw new Error(readonlyMsg);
        },
      } as unknown as D1Database;
      const batch = {
        queue: "rin-demo-tasks",
        messages: [
          {
            id: "m-ro",
            timestamp: new Date(),
            attempts: 1,
            body: { type: "demo:task", data: {}, _job: { id: "job-ro", generation: 1 } },
            ack: () => {
              acked += 1;
            },
            retry: () => {
              retried += 1;
            },
          },
        ],
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<unknown>;
      const qRes = await handleQueue(
        batch,
        { DB: roDb } as RinEnv,
        { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
      );
      expect(qRes.invalidated).toBe(false);
      expect(acked).toBe(1);
      expect(retried).toBe(0);
    } finally {
      console.error = origErr;
    }
  });

  test("handleScheduled filters mutatedTags via lookupAffectedPages and isPublicFallbackTag", async () => {
    const mkDb = () =>
      ({
        prepare: (sql: string) => ({
          bind: function () {
            return this;
          },
          first: async () => {
            if (sql.includes("site_settings")) return { value_json: "1" };
            return null;
          },
          all: async () => ({ success: true, results: [], meta: {} }),
          run: async () => ({ success: true, results: [], meta: { changes: 1 } }),
        }),
        batch: async () => [],
      }) as unknown as D1Database;

    const privateHost = {
      reconcileForCron: async () => {},
      runCronAll: async (ctx: { db: D1Database }) => {
        await ctx.db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind("2020-01-01").run();
        await ctx.db
          .prepare(
            "INSERT INTO site_settings (key, value_json, is_public) VALUES ('ai.apiKey', '\"secret\"', 0)",
          )
          .run();
      },
    };
    const privRes = await handleScheduled(
      {} as ScheduledController,
      { DB: mkDb() } as RinEnv,
      {} as ExecutionContext,
      [],
      [],
      privateHost as never,
    );
    expect(privRes.invalidated).toBe(false);

    const publicHost = {
      reconcileForCron: async () => {},
      runCronAll: async (ctx: { db: D1Database }) => {
        await ctx.db
          .prepare("UPDATE site_settings SET value_json = ? WHERE key = ?")
          .bind('"New Name"', "site.name")
          .run();
      },
    };
    const pubRes = await handleScheduled(
      {} as ScheduledController,
      { DB: mkDb() } as RinEnv,
      {} as ExecutionContext,
      [],
      [],
      publicHost as never,
    );
    expect(pubRes.invalidated).toBe(true);
    expect(pubRes.mutatedTags).toContain("site:siteName");
  });

  test("readServerPluginSnapshot falls back to cached or default states on D1 quota/readonly error", async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
      const manifests: FeatureManifest[] = [
        { id: "alpha", name: "Alpha", description: "", defaultEnabled: true, slots: [] },
        { id: "beta", name: "Beta", description: "", defaultEnabled: false, slots: [] },
      ];
      const quotaDb = {
        prepare: () => ({
          bind: function () {
            return this;
          },
          all: async () => {
            throw new Error(D1_WRITE_QUOTA_MSG);
          },
        }),
      } as unknown as D1Database;

      const defaultSnap = await readServerPluginSnapshot(quotaDb, manifests);
      expect(defaultSnap.states.alpha).toBe(true);
      expect(defaultSnap.states.beta).toBe(false);
      expect(defaultSnap.epoch).toBe(1);

      const fallbackSnap = await readServerPluginSnapshot(quotaDb, manifests, undefined, {
        states: { alpha: false, beta: true },
        configs: { beta: { k: "v" } },
        epoch: 7,
        fingerprint: computeSnapshotFingerprint(
          7,
          { alpha: false, beta: true },
          { beta: { k: "v" } },
        ),
        expiresAt: 0,
      });
      expect(fallbackSnap.states).toEqual({ alpha: false, beta: true });
      expect(fallbackSnap.configs).toEqual({ beta: { k: "v" } });
      expect(fallbackSnap.epoch).toBe(7);
    } finally {
      console.error = origErr;
    }
  });

  test("handleQueue/handleScheduled/handleEmail guard reconcile quota errors cleanly", async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
      const db = {} as D1Database;
      const quotaHost = {
        reconcileForQueue: async () => {
          throw new Error(D1_WRITE_QUOTA_MSG);
        },
        reconcileForCron: async () => {
          throw new Error("SQLITE_READONLY: attempt to write a readonly database");
        },
        reconcileForEmail: async () => {
          throw new Error(D1_WRITE_QUOTA_MSG);
        },
      };

      let acked = 0;
      let retried = 0;
      const qRes = await handleQueue(
        {
          queue: "rin-tasks",
          messages: [
            {
              id: "m1",
              timestamp: new Date(),
              attempts: 1,
              body: { type: "demo:task", data: {} },
              ack: () => {
                acked += 1;
              },
              retry: () => {
                retried += 1;
              },
            },
            {
              id: "m2",
              timestamp: new Date(),
              attempts: 1,
              body: { type: "demo:task", data: {} },
              ack: () => {
                acked += 1;
              },
              retry: () => {
                retried += 1;
              },
            },
          ],
          ackAll: () => {},
          retryAll: () => {},
        } as unknown as MessageBatch<unknown>,
        { DB: db } as RinEnv,
        {} as ExecutionContext,
        [],
        [],
        quotaHost as never,
      );
      expect(qRes.invalidated).toBe(false);
      expect(acked).toBe(2);
      expect(retried).toBe(0);

      const sRes = await handleScheduled(
        {} as ScheduledController,
        { DB: db } as RinEnv,
        {} as ExecutionContext,
        [],
        [],
        quotaHost as never,
      );
      expect(sRes.invalidated).toBe(false);

      const eRes = await handleEmail(
        {
          from: "a@example.com",
          to: "b@example.com",
          setReject: () => {},
        } as unknown as InboundEmailMessage,
        { DB: db } as RinEnv,
        {} as ExecutionContext,
        [],
        [],
        quotaHost as never,
      );
      expect(eRes.handled).toBe(false);
    } finally {
      console.error = origErr;
    }
  });

  test("handleScheduled bumps cacheEpoch when invalidating without an explicit bump and handles bump quota errors", async () => {
    let bumped = 0;
    const mkCronDb = (failBump: boolean) =>
      ({
        prepare: (sql: string) => {
          let params: unknown[] = [];
          const stmt = {
            bind: (...values: unknown[]) => {
              params = values;
              return stmt;
            },
            first: async () => {
              if (sql.includes("INSERT INTO site_settings") && params.includes("cache.epoch")) {
                if (failBump) throw new Error(D1_WRITE_QUOTA_MSG);
                bumped += 1;
                return { value_json: "2" };
              }
              if (sql.includes("site_settings")) return { value_json: "1" };
              return null;
            },
            all: async () => {
              if (sql.includes("INSERT INTO site_settings") && params.includes("cache.epoch")) {
                if (failBump) throw new Error(D1_WRITE_QUOTA_MSG);
                bumped += 1;
                return { success: true, results: [{ value_json: "2" }], meta: {} };
              }
              return { success: true, results: [], meta: {} };
            },
            run: async () => ({ success: true, results: [], meta: { changes: 1 } }),
          };
          return stmt;
        },
        batch: async () => [],
      }) as unknown as D1Database;

    const mutatingHost = {
      reconcileForCron: async () => {},
      runCronAll: async (ctx: { db: D1Database }) => {
        await ctx.db
          .prepare("UPDATE site_settings SET value_json = ? WHERE key = ?")
          .bind('"Updated"', "site.name")
          .run();
      },
    };

    const okRes = await handleScheduled(
      {} as ScheduledController,
      { DB: mkCronDb(false) } as RinEnv,
      {} as ExecutionContext,
      [],
      [],
      mutatingHost as never,
    );
    expect(okRes.invalidated).toBe(true);
    expect(okRes.cacheEpoch).toBe(2);
    expect(bumped).toBe(1);

    const origErr = console.error;
    console.error = () => {};
    try {
      const failRes = await handleScheduled(
        {} as ScheduledController,
        { DB: mkCronDb(true) } as RinEnv,
        {} as ExecutionContext,
        [],
        [],
        mutatingHost as never,
      );
      expect(failRes.invalidated).toBe(false);
    } finally {
      console.error = origErr;
    }
  });

  test("isD1QuotaError and isD1ReadOnlyOrQuotaError traverse .cause chains safely", () => {
    const quotaCause = new Error(D1_WRITE_QUOTA_MSG);
    const wrappedQuota = new Error("D1 batch failed", { cause: quotaCause });
    const deepWrappedQuota = new Error("outer wrapper", {
      cause: new Error("middle wrapper", { cause: wrappedQuota }),
    });
    expect(isD1QuotaError(wrappedQuota)).toBe(true);
    expect(isD1QuotaError(deepWrappedQuota)).toBe(true);
    expect(isD1ReadOnlyOrQuotaError(wrappedQuota)).toBe(true);
    expect(isD1ReadOnlyOrQuotaError(deepWrappedQuota)).toBe(true);

    const readonlyCause = new Error("SQLITE_READONLY: attempt to write a readonly database");
    const wrappedReadonly = new Error("D1 batch failed", { cause: readonlyCause });
    expect(isD1QuotaError(wrappedReadonly)).toBe(false);
    expect(isD1ReadOnlyOrQuotaError(wrappedReadonly)).toBe(true);

    // String and plain-object causes
    expect(isD1QuotaError(new Error("wrapped", { cause: D1_WRITE_QUOTA_MSG }))).toBe(true);
    expect(
      isD1ReadOnlyOrQuotaError({
        message: "outer",
        cause: { message: "attempt to write a readonly database" },
      }),
    ).toBe(true);
    expect(isD1QuotaError(Object.create(null))).toBe(false);

    // Cyclic .cause chain must terminate safely without infinite recursion
    const cyclicA: Error & { cause?: unknown } = new Error("cyclic A");
    const cyclicB: Error & { cause?: unknown } = new Error("cyclic B", { cause: cyclicA });
    cyclicA.cause = cyclicB;
    expect(isD1QuotaError(cyclicA)).toBe(false);
    expect(isD1ReadOnlyOrQuotaError(cyclicA)).toBe(false);

    // Non-matching transient errors with primitive/null causes
    expect(
      isD1ReadOnlyOrQuotaError(
        new Error("Transient network reset", { cause: new Error("ECONNRESET") }),
      ),
    ).toBe(false);
    expect(isD1ReadOnlyOrQuotaError(new Error("oops", { cause: null }))).toBe(false);
    expect(isD1ReadOnlyOrQuotaError(new Error("oops", { cause: 42 }))).toBe(false);
  });

  test("handleAppError returns 503 common.d1QuotaExceeded for .cause-wrapped D1 quota/readonly errors", async () => {
    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.get("/wrapped-quota", () => {
      throw new Error("D1 batch failed", { cause: new Error(D1_WRITE_QUOTA_MSG) });
    });
    app.get("/wrapped-readonly", () => {
      throw new Error("D1 session failed", {
        cause: new Error("SQLITE_READONLY: attempt to write a readonly database"),
      });
    });

    const origErr = console.error;
    console.error = () => {};
    try {
      for (const path of ["/wrapped-quota", "/wrapped-readonly"]) {
        const res = await app.fetch(
          new Request(`https://rin.example${path}`, {
            headers: { "Accept-Language": "en-US" },
          }),
          { DB: {} as D1Database } as RinEnv,
        );
        expect(res.status).toBe(503);
        const body = (await res.json()) as {
          error: { code: string; message: string; messageKey: string };
        };
        expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
        expect(body.error.messageKey).toBe("common.d1QuotaExceeded");
      }
    } finally {
      console.error = origErr;
    }
  });

  test("handleQueue and handleScheduled handle .cause-wrapped D1 quota errors during execution, provenance lookup, and bumpCacheEpoch", async () => {
    const wrappedQuotaErr = () =>
      new Error("D1 batch failed", { cause: new Error(D1_WRITE_QUOTA_MSG) });
    const origErr = console.error;
    console.error = () => {};
    try {
      // 1. handleQueue during task execution
      let taskAcked = 0;
      let taskRetried = 0;
      const taskQuotaDb = {
        prepare: () => ({
          bind: function () {
            return this;
          },
          first: async () => ({ id: "job-c1", type: "demo:task", status: "queued", generation: 1 }),
          all: async () => ({ success: true, results: [], meta: {} }),
          run: async () => {
            throw wrappedQuotaErr();
          },
        }),
        batch: async () => {
          throw wrappedQuotaErr();
        },
      } as unknown as D1Database;
      const taskRes = await handleQueue(
        {
          queue: "rin-demo-tasks",
          messages: [
            {
              id: "m-cause-task",
              timestamp: new Date(),
              attempts: 1,
              body: { type: "demo:task", data: {}, _job: { id: "job-c1", generation: 1 } },
              ack: () => {
                taskAcked += 1;
              },
              retry: () => {
                taskRetried += 1;
              },
            },
          ],
          ackAll: () => {},
          retryAll: () => {},
        } as unknown as MessageBatch<unknown>,
        { DB: taskQuotaDb } as RinEnv,
        { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
      );
      expect(taskRes.invalidated).toBe(false);
      expect(taskAcked).toBe(1);
      expect(taskRetried).toBe(0);

      // 2. handleQueue post-batch provenance lookup and bumpCacheEpoch
      let lookupCalls = 0;
      let bumpCalls = 0;
      const mkPostBatchQueueDb = (mode: "lookup-fail" | "bump-fail") =>
        ({
          prepare: (sql: string) => {
            let params: unknown[] = [];
            const stmt = {
              bind: (...values: unknown[]) => {
                params = values;
                return stmt;
              },
              first: async () => {
                if (sql.includes("INSERT INTO site_settings") && params.includes("cache.epoch")) {
                  bumpCalls += 1;
                  if (mode === "bump-fail") throw wrappedQuotaErr();
                  return { value_json: "2" };
                }
                if (sql.includes("site_settings")) return { value_json: "1" };
                return null;
              },
              all: async () => {
                if (sql.includes("page_input_deps")) {
                  lookupCalls += 1;
                  if (mode === "lookup-fail") throw wrappedQuotaErr();
                }
                if (sql.includes("INSERT INTO site_settings") && params.includes("cache.epoch")) {
                  bumpCalls += 1;
                  if (mode === "bump-fail") throw wrappedQuotaErr();
                  return { success: true, results: [{ value_json: "2" }], meta: {} };
                }
                return { success: true, results: [], meta: {} };
              },
              run: async () => ({ success: true, results: [], meta: { changes: 1 } }),
            };
            return stmt;
          },
          batch: async () => [],
        }) as unknown as D1Database;

      const mutatingQueueHost = {
        reconcileForQueue: async () => {},
        dispatchQueueTask: async (_type: string, _data: unknown, ctx: { db: D1Database }) => {
          await ctx.db
            .prepare("UPDATE site_settings SET value_json = ? WHERE key = ?")
            .bind('"Updated"', "site.name")
            .run();
          return true;
        },
      };

      for (const mode of ["lookup-fail", "bump-fail"] as const) {
        let acked = 0;
        let retried = 0;
        const prevLookup = lookupCalls;
        const prevBump = bumpCalls;
        const qRes = await handleQueue(
          {
            queue: "rin-demo-tasks",
            messages: [
              {
                id: `m-${mode}`,
                timestamp: new Date(),
                attempts: 1,
                body: { type: "demo:task", data: {} },
                ack: () => {
                  acked += 1;
                },
                retry: () => {
                  retried += 1;
                },
              },
            ],
            ackAll: () => {},
            retryAll: () => {},
          } as unknown as MessageBatch<unknown>,
          { DB: mkPostBatchQueueDb(mode) } as RinEnv,
          { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
          [],
          [],
          mutatingQueueHost as never,
        );
        expect(qRes.invalidated).toBe(false);
        expect(acked).toBe(1);
        expect(retried).toBe(0);
        expect(lookupCalls).toBeGreaterThan(prevLookup);
        if (mode === "bump-fail") expect(bumpCalls).toBeGreaterThan(prevBump);
      }

      // 3. handleScheduled post-cron provenance lookup & bumpCacheEpoch with .cause-wrapped quota error
      const mutatingCronHost = {
        reconcileForCron: async () => {},
        runCronAll: async (ctx: { db: D1Database }) => {
          await ctx.db
            .prepare("UPDATE site_settings SET value_json = ? WHERE key = ?")
            .bind('"Updated"', "site.name")
            .run();
        },
      };
      for (const mode of ["lookup-fail", "bump-fail"] as const) {
        const prevLookup = lookupCalls;
        const prevBump = bumpCalls;
        const sRes = await handleScheduled(
          {} as ScheduledController,
          { DB: mkPostBatchQueueDb(mode) } as RinEnv,
          {} as ExecutionContext,
          [],
          [],
          mutatingCronHost as never,
        );
        expect(sRes.invalidated).toBe(false);
        expect(lookupCalls).toBeGreaterThan(prevLookup);
        if (mode === "bump-fail") expect(bumpCalls).toBeGreaterThan(prevBump);
      }
    } finally {
      console.error = origErr;
    }
  });
});
