import { describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import { handleMcpFastRequest } from "../handlers/mcp-fast.ts";
import { isDatabaseUnavailableError } from "../lib/worker-error.ts";
import { setWorkerAppConfig } from "../runtime-config.ts";

describe("worker-error and mcp-fast D1 resilience", () => {
  test("isDatabaseUnavailableError matches SQLITE_READONLY and readonly database", () => {
    expect(isDatabaseUnavailableError(new Error("SQLITE_READONLY"))).toBe(true);
    expect(isDatabaseUnavailableError(new Error("attempt to write a readonly database"))).toBe(
      true,
    );
    expect(isDatabaseUnavailableError(new Error("SyntaxError: unexpected token"))).toBe(false);
  });

  test("handleMcpFastRequest sets X-Rin-Degraded on write quota error and logs non-quota errors", async () => {
    setWorkerAppConfig({
      aotDispatch: {
        resolveRoutePluginIds: (path: string) => (path === "/mcp" ? ["mcp"] : []),
      },
    } as never);

    let mode: "quota" | "other" = "quota";
    const mkDb = () =>
      ({
        withSession() {
          return {
            prepare: () => ({
              bind: function () {
                return this;
              },
            }),
            batch: async () => [
              {
                results: [
                  {
                    token_id: mode === "quota" ? 101 : 102,
                    expires_at: null,
                    role: "admin",
                    status: "active",
                  },
                ],
              },
              { results: [{ value_json: JSON.stringify({ mcp: true }) }] },
            ],
          };
        },
        prepare: () => ({
          bind: function () {
            return this;
          },
          run: async () => {
            if (mode === "quota") {
              throw new Error("D1_ERROR: daily row write limit exceeded");
            }
            throw new Error("unexpected db crash");
          },
        }),
      }) as unknown as D1Database;

    const req = () =>
      new Request("https://rin.example/mcp", {
        method: "POST",
        headers: {
          Authorization: "Bearer rin_pat_fast_test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });

    const quotaRes = await handleMcpFastRequest(req(), { DB: mkDb() } as RinEnv);
    expect(quotaRes.status).toBe(200);
    expect(quotaRes.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");

    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      mode = "other";
      const otherRes = await handleMcpFastRequest(req(), { DB: mkDb() } as RinEnv);
      expect(otherRes.status).toBe(200);
      expect(otherRes.headers.get("X-Rin-Degraded")).toBeNull();
      expect(String(warnings[0]?.[0])).toContain("[mcp-fast] Failed to update PAT last_used_at");
    } finally {
      console.warn = origWarn;
    }
  });
});
