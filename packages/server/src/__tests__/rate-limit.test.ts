import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { RinEnv, ServerEnv } from "../env.ts";
import { AppError } from "../infra/errors.ts";
import { checkRateLimit, rateLimit } from "../middleware/rate-limit.ts";

describe("rate-limit middleware", () => {
  test("disables rate limiting when RATE_LIMITER binding is absent", async () => {
    const unboundEnv = { DB: {} as D1Database } as RinEnv;
    for (let i = 0; i < 5; i += 1) {
      const res = await checkRateLimit(unboundEnv, {
        scope: "test:unbound",
        key: "1.2.3.4",
        limit: 1,
        windowSec: 60,
      });
      expect(res).toEqual({ allowed: true, backend: "disabled", retryAfterSec: 0 });
    }
  });

  test("enforces Cloudflare Rate Limiting binding when present", async () => {
    const counts = new Map<string, number>();
    const env = {
      DB: {} as D1Database,
      RATE_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          const next = (counts.get(key) ?? 0) + 1;
          counts.set(key, next);
          return { success: next <= 1 };
        },
      },
    } as unknown as RinEnv;

    const app = new Router<ServerEnv>();
    app.onError((err, c) => {
      if (err instanceof AppError) {
        return c.json({ error: err.code }, err.status as 429);
      }
      return c.json({ error: "INTERNAL" }, 500);
    });
    app.get("/limited", rateLimit({ scope: "api:test", limit: 1, windowSec: 30 }), (c) =>
      c.json({ ok: true }),
    );

    const req = () =>
      app.fetch(
        new Request("https://rin.example/limited", {
          headers: { "CF-Connecting-IP": "198.51.100.10" },
        }),
        env,
      );

    const first = await req();
    expect(first.status).toBe(200);
    expect(first.headers.get("X-Rin-RateLimit-Backend")).toBe("cf-rate-limiter");

    const second = await req();
    expect(second.status).toBe(429);
    expect(second.headers.get("X-Rin-RateLimit-Backend")).toBe("cf-rate-limiter");
    expect(second.headers.get("Retry-After")).toBe("30");

    const unboundRes = await app.fetch(
      new Request("https://rin.example/limited", {
        headers: { "CF-Connecting-IP": "198.51.100.10" },
      }),
      { DB: {} as D1Database } as RinEnv,
    );
    expect(unboundRes.status).toBe(200);
    expect(unboundRes.headers.get("X-Rin-RateLimit-Backend")).toBe("disabled");
  });

  test("fails open with disabled backend when binding throws", async () => {
    const warnCalls: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnCalls.push(args);
    };
    try {
      const throwingEnv = {
        DB: {} as D1Database,
        RATE_LIMITER: {
          limit: async () => {
            throw new Error("binding unavailable");
          },
        },
      } as unknown as RinEnv;
      const res = await checkRateLimit(throwingEnv, {
        scope: "test:err",
        key: "1.2.3.4",
        limit: 1,
        windowSec: 60,
      });
      expect(res).toEqual({ allowed: true, backend: "disabled", retryAfterSec: 0 });
      expect(warnCalls).toHaveLength(1);
    } finally {
      console.warn = origWarn;
    }
  });
});
