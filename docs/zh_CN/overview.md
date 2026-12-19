# SDK 与架构总览

`@openrin/*` 是面向 Cloudflare Workers 与 D1 设计的开源边缘应用开发套件，以 25 个版本锁定的包组成严格向下的有向无环依赖图（DAG）。它不仅驱动 [Rin 博客系统](https://github.com/openRin/Rin)，也可以零 `apps/` 样板代码快速启动状态页、文档站、轻量 SaaS 或任何自托管边缘应用。

- 命令行与构建流水线：[OpenRin CLI 指南](./cli.md)
- 平台核心插件：[平台核心插件总览](./plugins/index.md)

## 25 个 `@openrin/*` 包与严格向下 DAG 分层

所有包统一采用精确版本锁定（lockstep），依赖方向严格自上而下，杜绝循环依赖并保证边缘运行时 Tree-Shaking 极致精简。

```mermaid
flowchart TD
  L0["Layer 0 · 零依赖基础原语<br/>contracts / db / jsx"]
  L1["Layer 1 · 基础能力层<br/>i18n / markdown / plugin-kernel / ui"]
  L2["Layer 2 · 内核与运行时层<br/>edge-core / core / theme-sdk / admin-runtime"]
  L3["Layer 3 · 组件与空壳服务端<br/>admin-ui / server"]
  L4A["Layer 4 · 9 个平台核心插件<br/>plugin-admin-console / plugin-auth / plugin-oauth-oidc /<br/>plugin-turnstile / plugin-renderer-jsx / plugin-themes /<br/>plugin-notifications / plugin-modules / plugin-mcp"]
  L4B["Layer 4 · 共享宿主壳<br/>web-host / admin-app"]
  L5["Layer 5 · 同步与部署工具链<br/>cli"]

  L5 --> L4B
  L4B --> L3
  L4A --> L3
  L3 --> L2
  L2 --> L1
  L1 --> L0
```

| 分层 | 包名 | 职责 |
| :--- | :--- | :--- |
| **Layer 0** | `@openrin/contracts` | 强类型 API 契约、微校验器（`v`）、零依赖边缘路由器（`Router`）、`RinPluginManifestSchema` 与 RBAC 角色基线 |
| **Layer 0** | `@openrin/db` | Cloudflare D1 查询辅助（`findOne`/`findMany`/`insertRow`/`updateRow`/`deleteRow`）、插件 KV 隔离与内置内核迁移（`0000_kernel.sql`） |
| **Layer 0** | `@openrin/jsx` | 零依赖同步 Micro-JSX 运行时与 HTML 文档渲染器（`renderHtmlDocument`） |
| **Layer 1** | `@openrin/i18n` | 轻量多语言词典（`zh-CN`/`zh-TW`/`en`/`ja`）、路由本地化以及动态扩展注册表（`registerTranslations`、`registerServerErrors`） |
| **Layer 1** | `@openrin/markdown` | 边缘安全 Markdown 编译、基于 `HTMLRewriter` 的 `sanitizeRenderedHtml`、TOC 提取与零依赖代码高亮 |
| **Layer 1** | `@openrin/plugin-kernel` | 面向 Workers 优化的 Cordis 风格插件微内核（Fiber 生命周期、同步/异步 DI、事件总线与 `PluginReconciler`） |
| **Layer 1** | `@openrin/ui` | 应用无关的 Vue 3 基础组件（`Rin*`）、拆分式 Less 样式（纯变量 `tokens.less` 与正文排版 `prose.less`）、`./ssr` 与 `./dom` 零框架工具 |
| **Layer 2** | `@openrin/edge-core` | 零业务逻辑的 Cloudflare Workers 空壳微内核（D1/R2 驱动、Static Engine、`<cf-live>` 与声明式 `resources`） |
| **Layer 2** | `@openrin/core` | 领域无关核心能力：动态 RBAC（`registerRolePermissions`）、`SETTING_KEYS`、共享页脚渲染器（`renderSiteFooterHtml`）、站点配置读写与缓存纪元（`cacheEpoch`） |
| **Layer 2** | `@openrin/theme-sdk` | 主题契约（`RinTheme`、含 `afterProse` 的 `ThemeContentSlots`）、SSR 布局原语、导航解析（`buildThemeNavItems` 含图标与提示）、分页链接辅助（`buildPaginationHref`）与主题参数解析（`resolveThemeSettings`） |
| **Layer 2** | `@openrin/admin-runtime` | 管理后台 SPA 运行时内核、HTTP/SWR 缓存、`coreApi`、插件宿主与 Vue Composables |
| **Layer 3** | `@openrin/admin-ui` | 后台通用布局、列表、批量操作、`PluginSlot` 与 Schema 表单组件 |
| **Layer 3** | `@openrin/server` | 纯空壳 API 与后台任务运行内核（`createApiApp`、D1 Session、动态 CORS、认证中间件、Queue/Cron/Email 调度） |
| **Layer 4** | `@openrin/plugin-admin-console` | 后台仪表盘、通用站点设置与待执行迁移系统通知 |
| **Layer 4** | `@openrin/plugin-auth` | 会话登录（Cookie/JWT）、PAT 令牌、用户管理、初始化引导与过期会话清理 |
| **Layer 4** | `@openrin/plugin-oauth-oidc` | 通用 OAuth2 / OIDC 多提供商登录（内置 GitHub/Google/Microsoft/Discord/GitLab 预设与旧配置自动迁移） |
| **Layer 4** | `@openrin/plugin-turnstile` | Cloudflare Turnstile 人机验证服务（`turnstile`）与设置区 |
| **Layer 4** | `@openrin/plugin-renderer-jsx` | 同步 Micro-JSX 服务端文档渲染服务（`renderer`） |
| **Layer 4** | `@openrin/plugin-themes` | 主题切换 API、外观参数配置页与仪表盘主题卡片 |
| **Layer 4** | `@openrin/plugin-notifications` | 统一通知中心（Webhook、Resend、Cloudflare Email 与第三方渠道扩展） |
| **Layer 4** | `@openrin/plugin-modules` | 模块开关、插件配置、孤立数据清理与 GitHub App 一键部署 |
| **Layer 4** | `@openrin/plugin-mcp` | Model Context Protocol JSON-RPC 端点（`/mcp`）与可扩展插件工具注册表 |
| **Layer 4** | `@openrin/web-host` | 共享 Cloudflare Worker 入口（`createWorkerHandler`）、SSR 宿主、边缘 PoP 缓存与客户端岛屿引导 |
| **Layer 4** | `@openrin/admin-app` | 共享 Vue 3 管理后台 SPA 壳（`mountAdminApp`）与声明式资源工作区 |
| **Layer 5** | `@openrin/cli` | `openrin` 命令行工具：插件同步、AOT 分发代码生成、Vite 打包、本地开发与 Cloudflare 一键部署 |

## 零 `apps/` 应用启动模型

基于 OpenRin SDK 构建任何新应用（博客、服务状态页、内部工具或定制 SaaS）都不需要维护 `apps/web` 或 `apps/admin` 样板目录。一个应用仓库只需要：

1. `rin.config.ts`：声明应用选用的平台插件、自定义业务插件、锁定插件及可选生命周期钩子。
2. `wrangler.jsonc`：配置 Worker 名称、D1（`DB`）与 Queue（`TASK_QUEUE`）绑定。
3. 业务插件目录（例如 `plugins/*`）与可选 `worker-hooks.ts`。

运行 `openrin sync` 或 `openrin build` 时，`@openrin/cli` 会自动在 `.rin/generated/` 中生成完整入口文件，将插件按目标运行时拆分并接入 `@openrin/web-host` 与 `@openrin/admin-app`：

```ts
// rin.config.ts —— 示例：最小化自定义状态页 / SaaS 应用
import { defineRinAppConfig } from "@openrin/cli";

export default defineRinAppConfig({
  adminTitle: "Status Admin",
  workerHooksModule: "./worker-hooks.ts",
  plugins: [
    "@openrin/plugin-admin-console",
    "@openrin/plugin-auth",
    "@openrin/plugin-renderer-jsx",
    "@openrin/plugin-notifications",
    "@openrin/plugin-modules",
    "@openrin/plugin-mcp",
    "plugins/incidents",
    "plugins/monitors",
  ],
  lockedPlugins: ["admin-console", "auth", "renderer-jsx", "modules"],
});
```

### 运行时宿主装配流程

```mermaid
flowchart LR
  CFG["rin.config.ts + wrangler.jsonc"] --> CLI["@openrin/cli (openrin sync / build)"]
  CLI --> GEN[".rin/generated/*"]
  GEN --> WEB["worker-entry.ts -> @openrin/web-host (createWorkerHandler)"]
  GEN --> ADM["admin-entry.ts -> @openrin/admin-app (mountAdminApp)"]
  GEN --> ISL["islands-boot.ts -> 零框架客户端岛屿"]
  GEN --> AOT["api-dispatch.ts -> AOT 路由/事件/服务闭包表"]
```

- **`worker-hooks.ts`**：通过 `WorkerLifecycleHooks` 向 `@openrin/web-host` 注入自定义 `siteContextFetcher`、`queryParamCacheRoutes`、`extraRoutes`、`metaExtraRoutes`、`onApiKernelInit`、`onAfterApiMutation` 与 `onQueueBatch`。
- **数据库迁移自动发现**：若应用根目录不存在 `migrations/`，`@openrin/cli` 会自动指向 `node_modules/@openrin/db/migrations` 中的内核表迁移（`0000_kernel.sql`），同时各插件声明的 `migrations` 会在运行时按需执行。

## 核心扩展注册 API

为了让 SDK 完全脱离特定业务领域，翻译词典、服务端错误文案与角色权限均采用**动态注册**机制，由应用层（如 `worker-hooks.ts`）或插件入口按需注入。

### 1. `registerTranslations` — 扩展多语言文案

从 `@openrin/i18n`（或 `@openrin/i18n/async`）导入，按语言（`SupportedLocale`：`zh-CN`、`zh-TW`、`en`、`ja`）合并自定义翻译分组：

```ts
import { registerTranslations } from "@openrin/i18n";

registerTranslations("zh-CN", {
  incidents: {
    title: "服务状态与事件",
    resolved: "已恢复：{{service}}",
  },
});

registerTranslations("en", {
  incidents: {
    title: "Status & Incidents",
    resolved: "Resolved: {{service}}",
  },
});
```

> 管理后台插件可通过 `admin.addMessages(locale, messages)` 直接注册文案，或通过 `admin.addLocaleLoader(loader)` 按当前语种懒加载词典（内置并发去重、切换语种前自动等待加载完成，并在插件禁用时自动卸载与取消在途写入）。

### 2. `registerServerErrors` — 注册本地化服务端错误码

从 `@openrin/i18n`（或 `@openrin/i18n/errors`）导入，为 `AppError` 抛出的自定义错误键注册多语言提示（支持 `{{param}}` 插值，缺失语言时自动回退至 `en`）：

```ts
import { registerServerErrors } from "@openrin/i18n/errors";
import { AppError } from "@openrin/server/errors";

registerServerErrors("en", {
  "incidents.notFound": "Incident #{{id}} was not found.",
});
registerServerErrors("zh-CN", {
  "incidents.notFound": "未找到编号为 #{{id}} 的事件。",
});

// 路由处理器中使用：
throw new AppError("NOT_FOUND", 404, "incidents.notFound", { params: { id: 42 } });
```

#### 编译期类型扩展（`declare module "@openrin/i18n"`）

应用与插件可通过 TypeScript 模块声明合并扩展 `I18nKeyRegistry` 与 `ServerErrorKeyRegistry`，让 `t(...)`、`AppError` 及 `translateServerError(...)` 在编译期严格校验自定义业务键（并可配合 `AssertExactDictionary` / `AssertExactFlatKeys` 强制约束各语种词典结构一致）：

```ts
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import type { incidentTranslations } from "./dictionaries/en.ts";
import type { incidentServerErrors } from "./errors/en.ts";

declare module "@openrin/i18n" {
  interface I18nKeyRegistry
    extends Record<FlattenDictionaryKeys<typeof incidentTranslations>, true> {}
  interface ServerErrorKeyRegistry extends Record<keyof typeof incidentServerErrors, true> {}
}
```

结合 CI 中的 `openrin check-i18n`，即可在构建前自动拦截缺失键、跨层重复、冗余未使用键与占位符不一致问题（详见 [OpenRin CLI 指南](./cli.md)）。

### 3. `registerRolePermissions` — 扩展 RBAC 权限矩阵

`@openrin/contracts` 默认定义了 3 个平台角色（`admin`、`author`、`member`）与 4 项基础权限（`site:manage`、`users:manage`、`modules:manage`、`media:upload`）。业务应用或插件可以通过 `@openrin/core` 的 `registerRolePermissions` 增量授予自定义权限，并与 `requirePermission(...)` 及 `:own` / `:any` 归属通配规则无缝协作：

```ts
import { registerRolePermissions } from "@openrin/core";

registerRolePermissions({
  admin: ["incidents:write:any", "incidents:delete:any"],
  author: ["incidents:write:own"],
  member: ["incidents:read"],
});
```

调用 `hasPermission(role, "incidents:write:own", { isOwner })` 时，若角色已拥有 `incidents:write:any` 则自动放行；否则检查 `:own` 权限与 `isOwner`。

### 4. `providesServices` 与 `requiresServices` — AOT 服务依赖闭包

在 Cloudflare Workers 冷启动与按需加载场景下，`@openrin/cli` 会读取每个插件 `rin.plugin.json` 中的 `serverCapabilities` 字段，在构建期生成 AOT 分发表（`.rin/generated/api-dispatch.ts`）。

当插件 A 提供某项运行时服务（例如 `turnstile`），而插件 B 仅在自己路由命中时才会按需加载并消费该服务时，必须通过 `providesServices` 与 `requiresServices` 声明依赖关系，让 CLI 在构建期计算**传递闭包（Transitive Closure）**，确保请求命中 B 的路由时 A 会被同步激活：

```json
// 服务提供方（例如 @openrin/plugin-turnstile/rin.plugin.json）
{
  "serverCapabilities": {
    "routes": [],
    "events": ["admin:settings-sections"],
    "providesServices": ["turnstile"]
  }
}
```

```json
// 服务消费方（例如业务插件 plugins/feedback/rin.plugin.json）
{
  "serverCapabilities": {
    "routes": ["/v1/feedback"],
    "requiresServices": ["turnstile"]
  }
}
```

在服务端代码中，消费方通过 `ctx.service("turnstile")` 或 `ctx.inject(["turnstile"], ...)` 获取服务实例，无需担心服务提供方尚未挂载或无路由而未被加载。

插件还可在 `serverCapabilities.bindings` 中声明依赖的 Cloudflare 绑定键（如 `"r2"`、`"queue"`、`"ai"`、`"analyticsEngine"`），应用也可通过 `rin.config.ts` 的 `bindings` 补充声明；`@openrin/cli` 会自动合并并在 `.rin/generated/server-plugins.ts` 中导出 `DECLARED_BINDINGS`，供 `/api/v1/health` 准确反映应用所需的绑定。

### 5. 类型化缓存范围与 D1 书签辅助（`@openrin/server/cache-scope`）

服务端路由与插件应统一使用 `@openrin/server/cache-scope` 提供的类型化函数，避免手写内部 `X-Rin-*` 响应头字符串：

```ts
import {
  cacheScopeMiddleware,
  resourceCacheScope,
  setCacheScope,
  skipD1Bookmark,
} from "@openrin/server/cache-scope";

app.use("/telemetry/*", cacheScopeMiddleware("none"));

app.post("/entries/:id/publish", async (c) => {
  setCacheScope(c, resourceCacheScope("entry", id), { deferStaticSync: true });
  return c.json({ ok: true });
});

app.post("/beacon", async (c) => {
  setCacheScope(c, "none");
  skipD1Bookmark(c);
  return c.json({ ok: true });
});
```

宿主与钩子层（如 `@openrin/web-host` 与 `worker-hooks.ts`）可通过 `getCacheScope(headers)` 与 `isStaticSyncDeferred(headers)` 读取这些信号。
