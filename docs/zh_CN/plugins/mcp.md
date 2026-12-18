# MCP 服务器

`@openrin/plugin-mcp`（插件 ID：`mcp`）在边缘运行时提供符合 Streamable HTTP 规范的 **Model Context Protocol（MCP）** JSON-RPC 2.0 端点（`/api/mcp`，完整地址 `https://blog.example.com/api/mcp`），并通过微内核 `mcp` 服务暴露可扩展的工具注册表，让任何业务或社区插件都能以几行代码把 API 或自定义能力暴露给 AI Agent（如 Claude、Cursor、Antigravity 等）。

## 用途与启用时机

- **何时启用**：当希望 AI 助手通过标准 MCP 协议安全查询站点信息、管理内容或调用插件自定义工具时启用。
- **锁定状态**：可选插件（`"locked": false`，`"defaultEnabled": true`），纯服务端插件（无 Admin SPA 体积开销）。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `mcp` |
| **Package** | `@openrin/plugin-mcp` |
| **目标入口** | `server`: `./src/server.ts` |
| **声明路由（`serverCapabilities.routes`）** | `/mcp`（对外挂载路径 `/api/mcp`） |
| **能力服务（`serverCapabilities.services`）** | `["mcp"]` |
| **注入依赖（`inject`）** | 必选：`router`；可选：`internalFetch`（供 `registerApiTool` 零网络开销内部调用 API 路由） |
| **提供服务** | `mcp`（`McpService`） |

### 协议与端点行为（`/api/mcp`）

- **对外端点地址**：`https://blog.example.com/api/mcp`
- **认证要求**：所有请求均需通过认证（支持个人访问令牌 `Authorization: Bearer rin_pat_...`、JWT 或 Session Cookie）；未登录时返回 `401` 并附带 `WWW-Authenticate: Bearer`。
- **HTTP 方法**：
  - `POST /api/mcp`：处理单条或批量（JSON 数组）JSON-RPC 2.0 消息；无 `id` 的通知消息返回 `202`；
  - `DELETE /api/mcp`：返回 `204`（会话关闭兼容）；
  - `GET /api/mcp`：返回 `405 Method Not Allowed`（`Allow: POST, DELETE, OPTIONS`）。
- **支持的协议版本**：`2025-06-18`、`2025-03-26`（默认）、`2024-11-05`，`serverInfo` 为 `{ name: "rin-mcp", version: "1.0.0" }`。
- **支持的 JSON-RPC 方法**：
  - `initialize`：协商协议版本并声明 `capabilities.tools`；
  - `ping`：健康探测；
  - `tools/list`：按当前登录用户的 RBAC 角色过滤并返回可见工具（基于 `canUseMcpTool(user.role, tool)`）；
  - `tools/call`：鉴权并执行工具，返回 `content: [{ type: "text", text: JSON.stringify(outcome.data) }]`；若发生写操作（`mutated && !isError`），自动附加 `X-Rin-Mutated: 1` 与 `X-Rin-Cache-Scope` 响应头，触发 Worker 边缘缓存失效。

### 内置核心工具

- **`get_site_info`**（只读，`mutating: false`）：内部调用 `/v1/site`，返回站点配置、启用模块/语言及当前认证用户信息。

### 提供的 DI 服务：`McpService`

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

- `registerApiTool(spec)`：自动将现有 REST API 包装为 MCP 工具——通过 `attachInternalContext` 透传当前用户身份与 `rawDb` 到 `internalFetch`，无需额外 HTTP 往返，自动转发 `authorization`、`cookie`、`accept-language`、`x-rin-locale` 请求头，并依据 HTTP Method 推导 `mutating`。

## 数据库表与迁移

无数据库表或迁移。

## 后台界面、设置与插槽贡献

无管理后台界面。用户可在 `plugin-auth` 提供的 **管理后台 → API 令牌（`https://blog.example.com/admin/tokens`）** 中生成 `rin_pat_*` 令牌连接 MCP 客户端。

### MCP 客户端配置示例

将以下配置添加到支持 Streamable HTTP 的 MCP 客户端（如 Claude Code、Cursor、Antigravity 等），替换为你生成的 `rin_pat_*` 令牌：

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

## 其他插件如何扩展或集成

### 1. 在 `rin.plugin.json` 中声明 `"mcp"` 服务

在消费 `mcp` 服务的插件清单中加入 `"services": ["mcp"]`，这样当请求命中 `/api/mcp` 时，AOT 分发表会自动加载你的插件并注册工具：

```json
{
  "serverCapabilities": {
    "routes": ["/v1/incidents"],
    "services": ["mcp"]
  }
}
```

### 2. 使用 `registerApiTool` 或 `registerTool` 注册工具

使用 `ctx.inject(["mcp"], ...)` 实现可选集成——即使管理员禁用了 `mcp` 插件，你的插件仍可正常运行；插件禁用时通过 `onDispose` 自动注销工具：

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

## 源码目录结构

```text
packages/plugin-mcp/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts      # 注册 mcp 服务（registerTool / registerApiTool）与 /mcp 懒加载路由
    ├── routes.ts      # Streamable HTTP JSON-RPC 2.0 路由、鉴权、批处理与缓存头传播
    └── core-tools.ts  # 内置 get_site_info 工具
```
