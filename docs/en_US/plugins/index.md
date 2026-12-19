# Platform Core Plugins

`openRin/sdk` ships 9 domain-agnostic platform plugins (`@openrin/plugin-*`). They run on the exact same `@openrin/plugin-kernel` lifecycle as community and application plugins, and compose cleanly via `rin.config.ts` to provide an admin console, authentication, human verification, JSX SSR rendering, theme management, notifications, module deployment, and an MCP server.

## Overview

| Plugin ID | Package | Targets | Lock Status | Responsibility | Docs |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `admin-console` | `@openrin/plugin-admin-console` | `admin` | **Locked** | Admin dashboard, general site settings, and pending-migration notices | [Admin Console](./admin-console.md) |
| `auth` | `@openrin/plugin-auth` | `server`, `admin` | **Locked** | Session auth (Cookie/JWT), PAT tokens, user management, initial setup, and Cron session pruning | [Auth & Users](./auth.md) |
| `renderer-jsx` | `@openrin/plugin-renderer-jsx` | `ssr` | **Locked** | Synchronous Micro-JSX SSR document renderer service (`renderer`) | [JSX SSR Renderer](./renderer-jsx.md) |
| `modules` | `@openrin/plugin-modules` | `server`, `admin` | **Locked** | Module toggles, plugin configs, orphan data purge, and GitHub App deployment | [Modules & Deploy](./modules.md) |
| `oauth-oidc` | `@openrin/plugin-oauth-oidc` | `server`, `admin` | Optional (default on) | Generic OAuth2 / OIDC multi-provider sign-in (with GitHub preset & discovery) | [Generic OAuth2 / OIDC Login](./oauth-oidc.md) |
| `turnstile` | `@openrin/plugin-turnstile` | `server`, `admin` | Optional (default on) | Cloudflare Turnstile human verification service (`turnstile`) and settings section | [Cloudflare Turnstile](./turnstile.md) |
| `themes` | `@openrin/plugin-themes` | `server`, `admin` | Optional (default on) | Theme switcher API, appearance editor, and active theme dashboard widget | [Themes Manager](./themes.md) |
| `notifications` | `@openrin/plugin-notifications` | `server`, `admin`, `migrations` | Optional (default on) | Unified notification hub (Webhook, Resend, Cloudflare Email, and custom providers) | [Notifications](./notifications.md) |
| `mcp` | `@openrin/plugin-mcp` | `server` | Optional (default on) | Model Context Protocol endpoint (`/mcp`) and extensible tool registry | [MCP Server](./mcp.md) |

## Locked vs Optional Plugins

| Category | Plugins | Runtime Toggle & Purge | App Customization |
| :--- | :--- | :--- | :--- |
| **Locked (`locked: true`)** | `admin-console`, `auth`, `renderer-jsx`, `modules` | Always enabled; cannot be disabled or purged from Admin, guaranteeing auth, SSR, and ops access | Lock additional domain plugins via `lockedPlugins` in `rin.config.ts` or `RIN_FORCE_PLUGINS` (e.g., Rin locks `entries`) |
| **Optional (`locked: false`)** | `oauth-oidc`, `turnstile`, `themes`, `notifications`, `mcp` | Enabled by default (`defaultEnabled: true`); toggle or purge anytime under **Admin → Modules** | Omit from `rin.config.ts` at build time for zero bundle footprint |

## How Platform Plugins Compose

Platform plugins never hardcode dependencies on each other's internals; instead they compose via **DI Services**, **Kernel Events**, and **Admin UI Slots**:

```mermaid
flowchart LR
  SETTINGS["admin-console<br/>settings:sections slot"]
  OAUTH["oauth-oidc<br/>admin:settings-sections"]
  TURN["turnstile<br/>providesServices: turnstile"]
  NOTIF["notifications<br/>notifier + queue"]
  MCP["mcp<br/>provides: mcp"]
  BIZ["Your Domain Plugin<br/>(e.g. entries / comments / incidents)"]

  OAUTH --> SETTINGS
  TURN --> SETTINGS
  NOTIF --> SETTINGS
  BIZ -. "requiresServices: turnstile" .-> TURN
  BIZ -. "notifier.notify / registerEvent" .-> NOTIF
  BIZ -. "mcp.registerTool / registerApiTool" .-> MCP
  BIZ -. "addSlot(dashboard:widgets / settings:sections)" .-> SETTINGS
```

- **Admin UI Slots**: `admin-console` hosts `dashboard:widgets`, `settings:sections`, and `shell:notices`, with automatic LIFO cleanup via `ctx.onDispose`.
- **Unified Settings Aggregation**: `@openrin/server` gathers plugin settings sections through `admin:settings-sections` during `GET`/`PATCH /v1/admin/settings` and preserves masked secrets automatically.
- **On-Demand AOT Activation**: cross-plugin service dependencies use `providesServices` + `requiresServices` so `@openrin/cli` computes transitive closures at build time with zero cold-start overhead.

## Next Steps

- Build a custom plugin or inspect the `rin.plugin.json` manifest contract: [Architecture & Manifest](/en/plugins/overview)
- Configure `rin.config.ts`, plugin env vars, and deployments: [OpenRin CLI Guide](../cli.md)
