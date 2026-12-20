# MCP Server

`@openrin/plugin-mcp` (plugin ID: `mcp`, optional / server-only) exposes a Streamable HTTP MCP JSON-RPC 2.0 endpoint at `/api/mcp` so plugins can publish tools to AI agents.


## Screenshots

![API tokens page for minting MCP / API access tokens and viewing setup guide](/screenshots/plugin-mcp-admin.webp)

## 1. Connect an AI Client

Create a `rin_pat_*` token under **Admin → API Tokens (`https://blog.example.com/admin/tokens`)** (provided by `plugin-auth`), then add this configuration to any Streamable HTTP MCP client (Claude Code, Cursor, Antigravity, etc.):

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
> Every `/api/mcp` request requires authentication (`rin_pat_*` PAT, JWT Bearer, or session cookie); unauthenticated requests return `401` with `WWW-Authenticate: Bearer`. The built-in read-only tool `get_site_info` works immediately for inspecting site config and token ownership.

## 2. Expose Plugin Tools to MCP

### ① Declare `"mcp"` in `rin.plugin.json`

Add `"mcp"` to `serverCapabilities.services` so AOT dispatch activates your plugin whenever `/api/mcp` is called:

```json
{
  "serverCapabilities": {
    "routes": ["/v1/incidents"],
    "services": ["mcp"]
  }
}
```

### ② Choose `registerApiTool` or `registerTool`

| Method | Best For | How It Works |
| :--- | :--- | :--- |
| **`mcp.registerApiTool(spec)`** | Wrapping an existing REST endpoint | Dispatches through `internalFetch` with zero network hop, forwards user identity, `rawDb`, `authorization`/`cookie`/`accept-language`/`x-rin-locale`, and derives `mutating` from HTTP method |
| **`mcp.registerTool(def)`** | Direct D1 queries or custom orchestration | Provide `inputSchema`, `mutating`, and `execute(args, toolCtx)` directly |

Use `ctx.inject(["mcp"], ...)` for optional integration so your plugin still runs when `mcp` is disabled, with automatic cleanup via `onDispose`:

```ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "incidents",
  inject: { required: ["router"], optional: ["mcp"] },
  apply(ctx) {
    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");

      // Option 1: Wrap an existing REST route declaratively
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

      // Option 2: Direct D1 query tool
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

## 3. Manifest & Reference (Protocol, Types & Source Layout)

| Field | Value |
| :--- | :--- |
| **Plugin ID / Package** | `mcp` / `@openrin/plugin-mcp` |
| **Lock Status / Entry** | Optional (`"defaultEnabled": true`), server-only `./src/server.ts` (no DB tables, no Admin UI) |
| **Route / Capability** | `/mcp` (externally `/api/mcp`), `services: ["mcp"]` |
| **Injected / Provided** | Required `router`, optional `internalFetch`; provides `mcp` (`McpService`) |

<details>
<summary>Expand protocol behavior, <code>McpService</code> interface &amp; source layout</summary>

### Protocol & Endpoint Behavior (`/api/mcp`)

- **HTTP Methods**:
  - `POST /api/mcp`: handles single and batched JSON-RPC 2.0 payloads; notifications (omitting `id`) return `202`;
  - `DELETE /api/mcp`: returns `204` for session close compatibility;
  - `GET /api/mcp`: returns `405 Method Not Allowed` (`Allow: POST, DELETE, OPTIONS`).
- **Protocol Versions**: `2025-06-18`, `2025-03-26` (default), `2024-11-05`; `serverInfo: { name: "rin-mcp", version: "1.0.0" }`.
- **JSON-RPC Methods**:
  - `initialize`: negotiates protocol version and declares `capabilities.tools`;
  - `ping`: liveness check;
  - `tools/list`: filters registered tools by the authenticated user's RBAC role via `canUseMcpTool(user.role, tool)`;
  - `tools/call`: authorizes and executes the tool, returning `content: [{ type: "text", text: JSON.stringify(outcome.data) }]`; on mutating calls (`mutated && !isError`), sets `X-Rin-Mutated: 1` and `X-Rin-Cache-Scope` so the Worker host invalidates edge caches.

### `McpService` Interface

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

### Source Layout

```text
packages/plugin-mcp/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts      # Provides mcp service (registerTool / registerApiTool) & lazy /mcp router
    ├── routes.ts      # Streamable HTTP JSON-RPC 2.0 handler, auth, batching & cache headers
    └── core-tools.ts  # Built-in get_site_info tool
```

</details>
