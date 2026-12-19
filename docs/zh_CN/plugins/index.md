# 平台核心插件

`openRin/sdk` 内置了 9 个领域无关的平台核心插件（`@openrin/plugin-*`）。它们与社区插件和业务插件运行在同一套 `@openrin/plugin-kernel` 生命周期之上，通过 `rin.config.ts` 按需组合即可为任意边缘应用提供后台控制台、身份认证、人机验证、JSX 服务端渲染、主题管理、通知中心、模块部署与 MCP 接口能力。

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

| 类型 | 包含插件 | 运行时启停与清理 | 业务扩展方式 |
| :--- | :--- | :--- | :--- |
| **锁定插件（`locked: true`）** | `admin-console`、`auth`、`renderer-jsx`、`modules` | 始终启用，后台无法禁用或清理，保障基础认证、SSR 与运维入口 | 可在 `rin.config.ts` 的 `lockedPlugins` 或 `RIN_FORCE_PLUGINS` 中追加锁定自有核心插件（如 Rin 锁定了 `entries`） |
| **可选插件（`locked: false`）** | `oauth-oidc`、`turnstile`、`themes`、`notifications`、`mcp` | 默认启用（`defaultEnabled: true`），可在 **管理后台 → 功能模块** 随时启停或清理数据 | 也可直接在 `rin.config.ts` 中移除，实现构建期零体积裁剪 |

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

- **后台扩展点**：`admin-console` 提供 `dashboard:widgets`、`settings:sections` 与 `shell:notices` 插槽；禁用插件时由 `ctx.onDispose` 自动卸载。
- **服务端配置聚合**：`@openrin/server` 在 `GET/PATCH /v1/admin/settings` 中通过 `admin:settings-sections` 瀑布事件收集各插件配置段，并自动保留密钥（`preserveSecrets`）。
- **按需 AOT 激活**：跨插件服务调用通过 `providesServices` + `requiresServices` 在构建期计算传递依赖闭包，保持冷启动零冗余开销。

## 下一步

- 编写自定义插件或了解 `rin.plugin.json` 清单规范：[插件架构与清单](/plugins/overview)
- 配置 `rin.config.ts`、插件环境变量与部署流水线：[OpenRin CLI 指南](../cli.md)
