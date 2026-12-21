import { describe, expect, test } from "bun:test";
import type { RinEnv, ServerEnv } from "../env.ts";
import { Router } from "../host/router.ts";
import { handleAppError, isD1QuotaError } from "../infra/errors.ts";
import { handleQueue } from "../runtime.ts";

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
});
