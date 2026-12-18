# MCP Server

`@openrin/plugin-mcp` (plugin ID: `mcp`) exposes a Streamable HTTP **Model Context Protocol (MCP)** JSON-RPC 2.0 endpoint at `/api/mcp` (`https://blog.example.com/api/mcp`) and provides an extensible `mcp` DI service so any domain or community plugin can publish tools to AI agents (Claude, Cursor, Antigravity, etc.) with a few lines of TypeScript.

## Purpose & When to Enable

- **When to enable**: Enable when AI agents should inspect site state, manage content, or invoke plugin-specific tools over standard MCP.
- **Lock status**: Optional (`"locked": false`, `"defaultEnabled": true`). Server-only plugin with zero Admin SPA bundle impact.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `mcp` |
| **Package** | `@openrin/plugin-mcp` |
| **Entrypoint** | `server`: `./src/server.ts` |
| **Routes (`serverCapabilities.routes`)** | `/mcp` (externally mounted at `/api/mcp`) |
| **Capabilities (`serverCapabilities.services`)** | `["mcp"]` |
| **Injected Services** | Required: `router`; Optional: `internalFetch` (used by `registerApiTool` for in-process API dispatch) |
| **Service Provided** | `mcp` (`McpService`) |

### Protocol & Endpoint Behavior (`/api/mcp`)

- **Public Endpoint URL**: `https://blog.example.com/api/mcp`
- **Authentication**: Requires an authenticated user (`Authorization: Bearer rin_pat_...`, JWT Bearer, or session cookie). Returns `401` with `WWW-Authenticate: Bearer` when unauthenticated.
- **HTTP Methods**:
  - `POST /api/mcp`: handles single and batched JSON-RPC 2.0 payloads; JSON-RPC notifications (omitting `id`) return `202`;
  - `DELETE /api/mcp`: returns `204` for client session close compatibility;
  - `GET /api/mcp`: returns `405 Method Not Allowed` (`Allow: POST, DELETE, OPTIONS`).
- **Protocol Versions**: `2025-06-18`, `2025-03-26` (default), `2024-11-05`; `serverInfo: { name: "rin-mcp", version: "1.0.0" }`.
- **JSON-RPC Methods**:
  - `initialize`: negotiates protocol version and declares `capabilities.tools`;
  - `ping`: liveness check;
  - `tools/list`: filters registered tools by the authenticated user's RBAC role via `canUseMcpTool(user.role, tool)`;
  - `tools/call`: authorizes and executes the tool, returning `content: [{ type: "text", text: JSON.stringify(outcome.data) }]`; on mutating calls (`mutated && !isError`), sets `X-Rin-Mutated: 1` and `X-Rin-Cache-Scope` so the Worker host invalidates edge caches.

### Built-in Core Tool

- **`get_site_info`** (read-only, `mutating: false`): calls `/v1/site` internally and returns site configuration, enabled modules/locales, and the authenticated token owner.

### DI Service Provided: `McpService`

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

- `registerApiTool(spec)`: declaratively wraps an existing REST route as an MCP tool—uses `attachInternalContext` to forward the authenticated user and `rawDb` over `internalFetch` with zero network hop, copies `authorization`, `cookie`, `accept-language`, and `x-rin-locale`, and defaults `mutating` from the HTTP method.

## Database Tables & Migrations

None.

## Admin UI, Settings & Slots

None. Users create `rin_pat_*` tokens under **Admin → API Tokens (`https://blog.example.com/admin/tokens`)** (provided by `plugin-auth`) to connect MCP clients.

### MCP Client Configuration

Add the following snippet to any Streamable HTTP MCP client (Claude Code, Cursor, Antigravity, etc.) with your generated `rin_pat_*` token:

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

## Extending or Integrating

### 1. Declare `"mcp"` in `rin.plugin.json`

Add `"mcp"` to `serverCapabilities.services` so AOT dispatch activates your plugin whenever `/api/mcp` is called:

```json
{
  "serverCapabilities": {
    "routes": ["/v1/incidents"],
    "services": ["mcp"]
  }
}
```

### 2. Register Tools via `registerApiTool` or `registerTool`

Use `ctx.inject(["mcp"], ...)` for optional integration so your plugin still works if `mcp` is disabled, and clean up automatically via `onDispose`:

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

## Source Layout

```text
packages/plugin-mcp/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts      # Provides mcp service (registerTool / registerApiTool) & lazy /mcp router
    ├── routes.ts      # Streamable HTTP JSON-RPC 2.0 handler, auth, batching & cache headers
    └── core-tools.ts  # Built-in get_site_info tool
```
