import { describe, expect, test } from "bun:test";
import type { UserDTO } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { McpService } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { createMcpRoutes } from "../routes.ts";

const TEST_USER: UserDTO = {
  id: 7,
  username: "reader",
  displayName: "Reader",
  email: "reader@example.com",
  avatarUrl: null,
  role: "viewer",
  status: "active",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function createApp(mcpService: McpService, user: UserDTO | null = TEST_USER) {
  const app = new Router<ServerEnv>();
  app.use("*", async (c, next) => {
    if (user) {
      c.set("user", user);
    }
    return next();
  });
  app.route(
    "/mcp",
    createMcpRoutes(() => new Response("ok"), mcpService),
  );
  return app;
}

describe("createMcpRoutes", () => {
  test("requires mcpService and delegates tools/list and tools/call without bypassing permissions", async () => {
    const listedRoles: string[] = [];
    const called: Array<{ name: string; role: string | null }> = [];
    const mcpService: McpService = {
      registerTool: () => () => {},
      registerApiTool: () => () => {},
      listTools(role) {
        listedRoles.push(role);
        return role === "admin"
          ? [
              {
                name: "rin_get_site_info",
                description: "Get site info",
                inputSchema: { type: "object" },
                mutating: false,
                execute: async () => ({ data: { ok: true } }),
              },
            ]
          : [];
      },
      async executeTool(name, _args, ctx) {
        called.push({ name, role: ctx.user?.role ?? null });
        if (name === "rin_get_site_info" && ctx.user?.role !== "admin") {
          return { data: { error: "Forbidden" }, isError: true };
        }
        if (name === "rin_get_site_info") {
          return { data: { site: "demo" } };
        }
        return null;
      },
    };

    const app = createApp(mcpService);
    const env = {} as RinEnv;

    const listRes = await app.request(
      "/mcp",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      },
      env,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result: { tools: unknown[] } };
    expect(listJson.result.tools).toEqual([]);
    expect(listedRoles).toEqual(["viewer"]);

    const callRes = await app.request(
      "/mcp",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "rin_get_site_info", arguments: {} },
        }),
      },
      env,
    );
    expect(callRes.status).toBe(200);
    const callJson = (await callRes.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(callJson.result.isError).toBe(true);
    expect(JSON.parse(callJson.result.content[0]!.text)).toEqual({ error: "Forbidden" });
    expect(called).toEqual([{ name: "rin_get_site_info", role: "viewer" }]);
  });

  test("rejects oversized JSON-RPC batch arrays (> 20) with HTTP 400 and code -32600", async () => {
    const mcpService: McpService = {
      registerTool: () => () => {},
      registerApiTool: () => () => {},
      listTools: () => [],
      executeTool: async () => null,
    };
    const app = createApp(mcpService);
    const oversized = Array.from({ length: 21 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "ping",
    }));
    const res = await app.request(
      "/mcp",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(oversized),
      },
      {} as RinEnv,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32600);
  });
});
