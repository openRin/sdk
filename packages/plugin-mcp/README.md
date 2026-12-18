# `@openrin/plugin-mcp`

Streamable HTTP Model Context Protocol (MCP) JSON-RPC 2.0 endpoint (`/mcp`) and extensible `mcp` DI tool registry for AI agents.

## Exports

- `@openrin/plugin-mcp/server` — Server plugin providing `Services["mcp"]` (`registerTool`, `registerApiTool`, `listTools`, `executeTool`), mounting `/mcp`, and registering `get_site_info`
- `@openrin/plugin-mcp/rin.plugin.json` — Plugin manifest (`id: "mcp"`)

## Documentation

- English: [MCP Server](../../docs/en_US/plugins/mcp.md)
- 简体中文：[MCP 服务器](../../docs/zh_CN/plugins/mcp.md)
