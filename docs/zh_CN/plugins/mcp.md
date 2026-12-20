# MCP 服务器

`@openrin/plugin-mcp`（插件 ID：`mcp`，可选、纯服务端）在 `/api/mcp` 提供 Streamable HTTP 规范的 MCP JSON-RPC 2.0 端点，并允许任意插件向 AI Agent 暴露自定义工具。


## 界面预览

![API 令牌管理页：生成 MCP / API 访问令牌与接入指南入口](/screenshots/plugin-mcp-admin.webp)

## 1. 连接 AI 客户端

先在 **管理后台 → API 令牌（`https://blog.example.com/admin/tokens`）**（由 `plugin-auth` 提供）生成 `rin_pat_*` 令牌，再将以下配置添加到支持 Streamable HTTP 的 MCP 客户端（Claude Code、Cursor、Antigravity 等）：

```json
{
  "mcpServers": {
    "rin": {
      "url": "https://blog.example.com/api/mcp",
      "headers": {
        "Authorization": "Bearer rin_pat_your_token_here"
      }
    }
  }
}
```

> [!NOTE]
> 所有 `/api/mcp` 请求均需认证（支持 `rin_pat_*` PAT、JWT 或 Session Cookie）；未登录返回 `401` 并附带 `WWW-Authenticate: Bearer`。内置核心工具 `get_site_info`（只读）可立即用于查询站点配置与当前认证用户。

## 2. 在插件中向 MCP 暴露工具

### ① 在 `rin.plugin.json` 中声明 `"mcp"` 服务

在消费 `mcp` 服务的插件清单中加入 `"services": ["mcp"]`，使 AOT 分发表在请求命中 `/api/mcp` 时自动激活你的插件并注册工具：

```json
{
  "serverCapabilities": {
    "routes": ["/v1/incidents"],
    "services": ["mcp"]
  }
}
```

### ② 选用 `registerApiTool` 或 `registerTool` 注册工具

| 方法 | 适用场景 | 机制 |
| :--- | :--- | :--- |
| **`mcp.registerApiTool(spec)`** | 已有 REST API 接口想直接暴露给 AI | 通过 `internalFetch` 零网络开销复用现有路由、透传用户身份与 `rawDb`、转发 `authorization`/`cookie`/`accept-language`/`x-rin-locale`，并按 HTTP Method 自动推导 `mutating` |
| **`mcp.registerTool(def)`** | 需要直接查询 D1 或组合自定义逻辑 | 手动提供 `inputSchema`、`mutating` 与 `execute(args, toolCtx)` |

使用 `ctx.inject(["mcp"], ...)` 实现可选集成——即使管理员禁用了 `mcp` 插件，业务插件仍可正常运行；插件禁用时通过 `onDispose` 自动注销工具：

```ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "incidents",
  inject: { required: ["router"], optional: ["mcp"] },
  apply(ctx) {
    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");

      // 方式一：将已有 REST 接口声明式包装为 MCP 工具
      mcpCtx.onDispose(
        mcp.registerApiTool({
          name: "create_incident",
          description: "Create a new service incident report",
          method: "POST",
          path: "/v1/incidents",
          anyPermissions: ["incidents:write:any", "incidents:write:own"],
          inputSchema: {
            type: "object",
            required: ["title", "severity"],
            properties: {
              title: { type: "string" },
              severity: { type: "string", enum: ["minor", "major", "critical"] },
            },
          },
        }),
      );

      // 方式二：直接访问 D1 实现自定义工具逻辑
      mcpCtx.onDispose(
        mcp.registerTool({
          name: "count_open_incidents",
          description: "Count currently open incidents",
          inputSchema: { type: "object", properties: {} },
          mutating: false,
          async execute(_args, toolCtx) {
            const row = await toolCtx.rawDb
              .prepare("SELECT COUNT(*) AS count FROM incidents WHERE status = 'open'")
              .first<{ count: number }>();
            return { data: { openCount: Number(row?.count ?? 0) } };
          },
        }),
      );
    });
  },
});
```

## 3. 清单与参考（协议、类型与源码目录）

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID / Package** | `mcp` / `@openrin/plugin-mcp` |
| **锁定状态 / 入口** | 可选（`"defaultEnabled": true`），纯服务端 `./src/server.ts`（无数据库表、无后台界面） |
| **路由 / 服务能力** | `/mcp`（对外 `/api/mcp`）、`services: ["mcp"]` |
| **注入 / 提供服务** | 必选 `router`、可选 `internalFetch`；提供 `mcp`（`McpService`） |

<details>
<summary>展开协议端点细节、<code>McpService</code> 接口定义与源码目录</summary>

### 协议与端点行为（`/api/mcp`）

- **HTTP 方法**：
  - `POST /api/mcp`：处理单条或批量（JSON 数组）JSON-RPC 2.0 消息；无 `id` 的通知消息返回 `202`；
  - `DELETE /api/mcp`：返回 `204`（会话关闭兼容）；
  - `GET /api/mcp`：返回 `405 Method Not Allowed`（`Allow: POST, DELETE, OPTIONS`）。
- **支持的协议版本**：`2025-06-18`、`2025-03-26`（默认）、`2024-11-05`，`serverInfo` 为 `{ name: "rin-mcp", version: "1.0.0" }`。
- **支持的 JSON-RPC 方法**：
  - `initialize`：协商协议版本并声明 `capabilities.tools`；
  - `ping`：健康探测；
  - `tools/list`：按当前登录用户的 RBAC 角色过滤并返回可见工具（基于 `canUseMcpTool(user.role, tool)`）；
  - `tools/call`：鉴权并执行工具，返回 `content: [{ type: "text", text: JSON.stringify(outcome.data) }]`；写操作（`mutated && !isError`）自动附加 `X-Rin-Mutated: 1` 与 `X-Rin-Cache-Scope` 响应头，触发 Worker 边缘缓存失效。

### `McpService` 接口

```ts
export interface McpService {
  registerTool(def: McpToolDefinition): Disposer;
  registerApiTool(spec: McpApiToolSpec): Disposer;
  listTools(role: Role): McpToolDefinition[];
  executeTool(
    name: string,
    args: Record<string, unknown>,
    ctx: McpToolExecutionContext,
  ): Promise<McpToolResult | null>;
}
```

### 源码目录结构

```text
packages/plugin-mcp/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts      # 注册 mcp 服务（registerTool / registerApiTool）与 /mcp 懒加载路由
    ├── routes.ts      # Streamable HTTP JSON-RPC 2.0 路由、鉴权、批处理与缓存头传播
    └── core-tools.ts  # 内置 get_site_info 工具
```

</details>
