# 平台核心插件

`openRin/sdk` 内置了 9 个领域无关的平台核心插件（`@openrin/plugin-*`）。它们与社区插件和业务插件运行在同一套 `@openrin/plugin-kernel` 生命周期之上，通过 `rin.config.ts` 按需组合即可为任意边缘应用提供完整的后台控制台、身份认证、人机验证、JSX 服务端渲染、主题管理、通知中心、模块部署与 MCP 接口能力。

## 插件总览

| 插件 ID | 包名 | 目标入口 | 锁定状态 | 主要职责 | 详细文档 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `admin-console` | `@openrin/plugin-admin-console` | `admin` | **锁定（Locked）** | 后台仪表盘、通用站点设置与待执行迁移通知 | [Admin Console](./admin-console.md) |
| `auth` | `@openrin/plugin-auth` | `server`, `admin` | **锁定（Locked）** | 会话认证（Cookie/JWT）、PAT 令牌、用户管理、初始化引导与 Cron 清理 | [认证与用户权限](./auth.md) |
| `renderer-jsx` | `@openrin/plugin-renderer-jsx` | `ssr` | **锁定（Locked）** | 同步 Micro-JSX 服务端文档渲染服务（`renderer`） | [JSX 服务端渲染](./renderer-jsx.md) |
| `modules` | `@openrin/plugin-modules` | `server`, `admin` | **锁定（Locked）** | 模块开关、插件配置、孤立数据清理与 GitHub App 部署 | [模块与社区插件部署](./modules.md) |
| `oauth-oidc` | `@openrin/plugin-oauth-oidc` | `server`, `admin` | 可选（默认启用） | 通用 OAuth2 / OIDC 多提供商登录（内置 GitHub 等预设与自动发现） | [通用 OAuth2 / OIDC 登录](./oauth-oidc.md) |
| `turnstile` | `@openrin/plugin-turnstile` | `server`, `admin` | 可选（默认启用） | Cloudflare Turnstile 人机验证服务（`turnstile`）与设置区 | [Turnstile 人机验证](./turnstile.md) |
| `themes` | `@openrin/plugin-themes` | `server`, `admin` | 可选（默认启用） | 站点主题切换、外观参数配置页与仪表盘主题卡片 | [主题管理](./themes.md) |
| `notifications` | `@openrin/plugin-notifications` | `server`, `admin`, `migrations` | 可选（默认启用） | 统一通知中心（Webhook、Resend、Cloudflare Email 与插件渠道扩展） | [通知中心](./notifications.md) |
| `mcp` | `@openrin/plugin-mcp` | `server` | 可选（默认启用） | Model Context Protocol 端点（`/mcp`）与可扩展工具注册表 | [MCP 服务器](./mcp.md) |

## 锁定插件 vs 可选插件

- **锁定插件（`locked: true`）**：`admin-console`、`auth`、`renderer-jsx`、`modules` 在清单中声明了 `"locked": true`。它们在运行时始终保持启用，无法通过后台开关关闭或清理数据，确保站点始终具备基础认证、SSR 渲染与管理运维入口。应用也可以在 `rin.config.ts` 的 `lockedPlugins` 或环境变量 `RIN_FORCE_PLUGINS` 中追加锁定自己的核心业务插件（例如 Rin 博客额外锁定了 `entries`）。
- **可选插件（`locked: false`）**：`oauth-oidc`、`turnstile`、`themes`、`notifications`、`mcp` 默认启用（`defaultEnabled: true`），开发者既可以在 `rin.config.ts` 中裁剪不打包，也可以在运行时通过 **管理后台 → 功能模块** 随时启停或清理其数据。

## 插件如何协同工作

平台插件之间不直接硬编码彼此实现，而是通过微内核的 **服务注入（DI）**、**事件总线（Events）** 与 **管理后台插槽（Slots）** 松耦合协作：

```mermaid
flowchart LR
  SETTINGS["admin-console<br/>settings:sections 插槽"]
  OAUTH["oauth-oidc<br/>admin:settings-sections"]
  TURN["turnstile<br/>providesServices: turnstile"]
  NOTIF["notifications<br/>notifier + queue"]
  MCP["mcp<br/>provides: mcp"]
  BIZ["你的业务插件<br/>(如 entries / comments / incidents)"]

  OAUTH --> SETTINGS
  TURN --> SETTINGS
  NOTIF --> SETTINGS
  BIZ -. "requiresServices: turnstile" .-> TURN
  BIZ -. "notifier.notify / registerEvent" .-> NOTIF
  BIZ -. "mcp.registerTool / registerApiTool" .-> MCP
  BIZ -. "addSlot(dashboard:widgets / settings:sections)" .-> SETTINGS
```

- **后台扩展点**：`admin-console` 提供 `dashboard:widgets`、`settings:sections` 与 `shell:notices` 插槽；`themes`、`turnstile`、`oauth-oidc` 和业务插件直接挂载组件，禁用插件时由 `ctx.onDispose` 自动卸载。
- **服务端配置聚合**：`@openrin/server` 在 `GET/PATCH /v1/admin/settings` 中通过 `admin:settings-sections` 瀑布事件收集各插件的配置段（`turnstile`、`oauth`、`webhook` 等），并自动处理密钥保留（`preserveSecrets`）。
- **按需 AOT 激活**：除声明了 `serverCapabilities` 的常规路由/事件激活外，跨插件服务调用（例如业务插件消费 `turnstile`）通过 `providesServices` + `requiresServices` 在构建期计算依赖闭包，确保零冷启动浪费。
