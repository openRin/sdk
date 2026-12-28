# OpenRin CLI 指南

`@openrin/cli` 提供 `openrin` 可执行命令，统一负责 OpenRin 应用的插件同步、多目标代码生成（含 AOT 分发表）、管理后台与 Worker 打包、本地开发以及 Cloudflare Workers 自动化部署。

## 命令一览

| 使用场景 | 命令 | 产物 / 行为 |
| :--- | :--- | :--- |
| 同步插件清单并生成入口 | `openrin sync` | 解析 `rin.plugin.json` 并生成 `.rin/generated/*` |
| 全量构建 Web / Admin / Worker | `openrin build` | 执行 `sync` 后打包 Admin SPA 与 Web 客户端/Worker |
| 本地联调 Worker 与前端 | `openrin dev` | 构建并启动 `wrangler dev`（默认端口 `4321`） |
| 本地热更新调试管理后台 | `openrin dev --admin` | 执行 `sync` 后启动 Admin Vite HMR（默认端口 `4322`，代理 `/api`） |
| 一键部署至 Cloudflare | `openrin deploy` | 构建、自动创建 D1/Queue、保留远端绑定并执行部署 |
| 静态检查多语言完整度 | `openrin check-i18n [--sdk] [--cwd dir] [--json]` | 检查重复键、语种对齐、缺失/冗余键与占位符一致性 |
| 静态样式与代码安全守卫 | `openrin check-styles` / `openrin check-guards [--cwd dir] [--json]` | 检查禁止左边框规则、输入框 focus 样式规则（`input-focus-outline`、`input-focus-inset-ring`、`input-focus-utility`）及 12 项 Worker/安全/工程底线 |

<details>
<summary>展开 <code>.rin/generated/*</code> 与构建产物目录明细</summary>

- **`.rin/generated/`**：`openrin sync` 生成的 12 个虚拟入口文件：
  `worker-entry.ts`、`admin-entry.ts`、`admin-index.html`、`islands-boot.ts`、`server-plugins.ts`、`ssr-plugins.ts`、`admin-plugins.ts`、`islands.ts`、`api-dispatch.ts`、`plugin-assets.json`、`main.less`、`enhancer.ts`。
- **`.rin/dist/admin/`**：Vue 3 管理后台 SPA 产物。
- **`.rin/dist/web/client/`**：前端静态资源、主题/插件样式、岛屿脚本、内嵌 `/admin/` 与 `_headers`。
- **`.rin/dist/web/server/`**：ESModule 代码分割后的 Worker 产物（`index.js`、`chunks/*`）及最终 `wrangler.json`。
- **`.rin/.wrangler/state/`**：`openrin dev` 持久化本地 D1/Queue 状态目录。

</details>

## `rin.config.ts` 配置参考

在应用根目录创建 `rin.config.ts`，使用 `defineRinAppConfig` 导出配置：

```ts
import { defineRinAppConfig } from "@openrin/cli";

export default defineRinAppConfig({
  plugins: [
    "@openrin/plugin-admin-console",
    "@openrin/plugin-auth",
    "@openrin/plugin-renderer-jsx",
    "@openrin/plugin-modules",
    "plugins/my-feature",
  ],
  lockedPlugins: ["admin-console", "auth", "renderer-jsx", "modules"],
  adminTitle: "My App Admin",
  extraIslandTriggerSelector: "[data-my-island-trigger]",
  workerHooksModule: "./worker-hooks.ts",
  postDeployHookModule: "./scripts/deploy-hooks.ts",
  devPort: 4321,
  adminDevPort: 4322,
});
```

| 配置项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `plugins` | `readonly string[]` | `[]` | 默认加载的插件/主题列表，支持 `@scope/pkg`、`plugins/<id>`、`builtin:<id>`、`local:<path>` 或 GitHub 仓库 |
| `lockedPlugins` | `readonly string[]` | `[]` | 强制锁定启用的插件 ID，后台无法禁用或清理 |
| `bindings` | `readonly HealthBindingKey[]` | — | 额外声明的 Cloudflare 绑定键（`db`、`r2`、`siteMirror`、`queue`、`images`、`rateLimiter`、`ai`、`analyticsEngine`），合并至 `DECLARED_BINDINGS` |
| `adminTitle` | `string` | `"Rin Admin"` | 内嵌管理后台 HTML 的 `<title>` |
| `admin` | `boolean` | 自动检测 | 是否构建并提供内嵌管理后台 SPA；默认仅在存在声明 `admin` 入口的插件时启用。设为 `false` 可跳过 Admin SPA 构建、移除 `/admin/` 产物与 `_headers` 规则，并对 `/admin/` 返回 `404` |
| `extraIslandTriggerSelector` | `string` | — | 传递给 `bootIslands` 的额外点击水合 CSS 选择器 |
| `workerHooksModule` | `string` | — | 相对路径模块，导出 `{ hooks?, siteContextFetcher?, queryParamCacheRoutes? }` |
| `postDeployHookModule` | `string` | — | 相对路径模块，导出 `prepareConfig(ctx)` 与 `postDeploy(ctx)` 自定义部署钩子 |
| `devPort` | `number` | `4321` | `openrin dev` 本地 Worker 监听端口 |
| `adminDevPort` | `number` | `4322` | `openrin dev --admin` 本地 Vite 监听端口 |

## 插件来源与环境变量

`openrin sync` 会依次合并默认插件与环境变量配置，并使用 `RinPluginManifestSchema`（`manifestVersion: 2`）校验每个插件的 `rin.plugin.json`。

### 环境变量说明

| 环境变量 | 作用 |
| :--- | :--- |
| `RIN_BUILTIN_PLUGINS` | 若设置，**覆盖** `rin.config.ts` 中的 `plugins` 列表；逗号或换行分隔，支持纯插件 ID（映射到 `plugins/<id>`）或完整 spec |
| `RIN_PLUGINS` | 追加社区插件或可选插件（`community: true`），支持逗号、分号、空格或换行分隔，忽略 `#` 注释行 |
| `RIN_FORCE_PLUGINS` | 强制锁定的插件 ID 或插件 spec（若 spec 尚未在列表中会自动加入并标记 `forced: true`） |
| `RIN_VERSION` | 可选发布通道（`release`、`nightly`；历史 `rc`、`alpha` 自动归一为 `release`）或锁定语义化版本号，写入 `BUNDLED_BUILD_INFO.releaseChannel`（`main` 分支的 `dev` 仅从源码构建，不发布至 npm） |
| `GITHUB_TOKEN` | 下载私有 GitHub 插件仓库压缩包时使用的认证 Token |

### 支持的插件 Spec 语法

| 语法类型 | 示例 | 解析规则 |
| :--- | :--- | :--- |
| **npm 作用域包** | `@openrin/plugin-auth` | 通过 `node_modules` 解析 `rin.plugin.json`，生成 `/server`、`/admin`、`/ssr`、`/migrations`、`config-schema` 导入 |
| **工作区插件** | `plugins/entries` 或 `builtin:db-migrator` | 解析工作区下 `plugins/<id>` 目录 |
| **本地目录** | `local:../my-plugin` 或 `file:./vendor/theme` | 复制到 `.rin-plugins/plugin-<n>`（自动忽略 `node_modules`、`.git`、`dist`） |
| **GitHub 仓库** | `owner/repo`、`owner/repo#v1.0.0`、`owner/repo@main`、`owner/repo/subpath#ref`、`https://github.com/owner/repo/tree/main/packages/foo` | 下载 GitHub tarball 并解压至 `.rin-plugins/plugin-<n>` |

> [!NOTE]
> 社区插件的客户端岛屿键会自动加命名空间前缀 `${pluginId}:${islandName}`，避免与内置插件冲突。

### 构建期 CSS 导入守卫

- **何时触发**：在 `openrin sync`（扫描插件/主题声明的 `styles` 文件）与 `openrin build`（覆盖 Web 与 Admin 构建中的所有 `.less` 文件和 `.vue` `<style>` 块）阶段执行。
- **拦截内容**：禁止裸 `@import "@openrin/ui/styles/(index|tokens|prose|reset|primitives|controls|feedback).less"`，避免与宿主样式重复打包或造成层叠冲突。
- **正确做法**：直接使用全局 CSS 自定义属性（`var(--rin-*)`）；若确实需要 Less 变量/mixin 引用，请显式改用 `@import (reference)`。

## AOT 分发代码生成（`api-dispatch.ts`）

为避免每次 API 冷启动都加载全部插件，CLI 会读取各插件的 `serverCapabilities`，在构建期编译出零正则、基于路径分段 `switch` 树的 `.rin/generated/api-dispatch.ts`：

- **`resolveRoutePluginIds(path)`**：按静态路径匹配请求所需的插件 ID。
- **`isPublicReadPath(path)`**：判断匿名公开读路径（基于 `publicReadRoutes` 及内置 `/v1/health`、`/v1/site`）。
- **服务依赖闭包**：自动展开 `providesServices` → `requiresServices` 传递依赖，确保命中消费方时同步激活提供方。
- **`DECLARED_BINDINGS`（`server-plugins.ts`）**：汇总应用与插件依赖的 Cloudflare 绑定键并透传给 `/api/v1/health`。

<details>
<summary>展开 AOT 位掩码、能力映射与 <code>API_EVENT_SUBSCRIBERS</code> 内部细节</summary>

- **位掩码升级**：`resolveRoutePluginIds(path)` 跳过可选 `/api` 前缀后遍历静态分段字典树；当服务端插件数量 > 30 时自动切换为 `BigInt` 位掩码。
- **能力服务映射**：
  - `services` 包含 `"mcp"` → 自动注册 `/mcp` 路由命中；
  - `"resources"` → 自动注册 `/v1/admin/resources`；
  - `"notifier"` → 自动注册 `/v1/admin/notifications`；
  - `"cron"` / `"queue"` / `"email"` → 分别加入 `API_CRON_PLUGIN_IDS`、`API_QUEUE_PLUGIN_IDS`、`API_EMAIL_PLUGIN_IDS`；
  - `"middleware"` / `"markdown"` 或未声明 `serverCapabilities` → 标记为全局常驻（`root.mask` / `API_ALWAYS_ACTIVE_PLUGIN_IDS`）。
- **`API_EVENT_SUBSCRIBERS`**：按 `events` 建立事件名到订阅插件 ID 列表的静态映射（`"*"` 视为常驻）。
- **`DECLARED_BINDINGS` 来源**：自动汇总 `"db"`、使用 `queue` 服务的插件、插件 `serverCapabilities.bindings`、`wrangler.jsonc`/`wrangler.json` 中未注释的绑定以及 `rin.config.ts` 的 `bindings`，按 `HEALTH_BINDING_KEYS` 规范顺序导出。

</details>

## Cloudflare 自动化部署（`openrin deploy`）

`openrin deploy` 面向本地 CLI、GitHub Actions 与 Cloudflare Workers Builds（`WORKERS_CI=1`）提供开箱即用的零手工配置部署流程：

```mermaid
flowchart LR
  BUILD["构建 .rin/dist (Workers CI 已存在产物时跳过)"] --> REMOTE["拉取远端 Worker 已有绑定"]
  REMOTE --> D1["解析或自动创建 D1 (默认 apac) + 开启全局读副本"]
  D1 --> Q["解析或自动创建 Queue (max_batch_size: 1)"]
  Q --> MERGE["合并远端 Dashboard 绑定 + 执行 prepareConfig 钩子"]
  MERGE --> MIG["wrangler d1 migrations apply DB --remote"]
  MIG --> DEP["wrangler deploy --keep-vars + 执行 postDeploy 钩子"]
```

### 1. 自动保留 Cloudflare Dashboard 绑定

若设置了 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`，`openrin deploy` 会在部署前拉取远端 Worker 的现有绑定列表，并由 `mergeRemoteBindingsIntoWranglerConfig` 自动合并进 `.rin/dist/web/server/wrangler.json`（不覆盖本地已声明的同名绑定）。部署命令还会附带 `--keep-vars`，保护控制台环境变量与 Secrets。

<details>
<summary>展开自动保留的 17 类 Cloudflare 绑定类型</summary>

`r2_bucket`、`kv_namespace`、`d1`、`queue`、`service`、`ai`、`browser`、`images`、`version_metadata`、`hyperdrive`、`vectorize`、`analytics_engine`、`mtls_certificate`、`send_email`、`durable_object_namespace`、`secrets_store_secret`、`ratelimit`。

</details>

### 2. D1 数据库与 Queue 自动编排

- **D1 数据库解析优先级**：`DB_ID` 环境变量 → 已预配置的 `wrangler.jsonc` `database_id`（非全零占位符） → 远端 Worker 现有 `DB` 绑定 → 查找同名 D1 → 若不存在则自动执行 `wrangler d1 create <dbName> --location <loc>`。
- **D1 区域默认 `"apac"`**：可通过 `D1_LOCATION` 或 `DB_LOCATION` 覆盖，有效值为 `weur`、`eeur`、`apac`、`oc`、`wnam`、`enam`。
- **全局读副本**：若具备 API Token，自动调用 Cloudflare API 开启 `read_replication: { mode: "auto" }`。
- **Queue 队列**：按 `QUEUE_NAME` → `wrangler.jsonc` 中的 `queues.producers[0].queue` → `${workerName}-tasks` 决定队列名，缺失时自动创建，并以 `binding: "TASK_QUEUE"` 与 `max_batch_size: 1` 写入最终配置。
- **Workers Builds 降级容错**：在 `WORKERS_CI=1` 下若构建 Token 缺少 D1/Queue 编辑权限，CLI 会记录警告并安全跳过资源创建与远程迁移，避免阻断发布。

### 3. 部署相关环境变量

| 环境变量 | 说明 |
| :--- | :--- |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` | 用于拉取远端绑定、开启 D1 读副本及供 `postDeployHookModule` 使用 |
| `WORKER_NAME` / `DB_NAME` / `DB_ID` | 覆盖 `wrangler.jsonc` 中的 Worker 名称、D1 名称或 UUID |
| `D1_LOCATION` / `DB_LOCATION` | 新建 D1 时的区域提示（默认 `apac`） |
| `QUEUE_NAME` | 覆盖任务队列名称（默认 `${workerName}-tasks`） |
| `WORKER_CRONS` | 逗号分隔的 Cron 表达式列表，写入 `triggers.crons` |
| `WORKER_CUSTOM_DOMAINS` | 逗号分隔的自定义域名列表，自动配置 `routes` 并将首个域名写入 `vars.SITE_ORIGIN` |
| `ALLOW_PROD_DEPLOY` | 本地保护开关：当目标为受保护名称（`rin-server` / `rin`）且非 CI/预配置模式时需显式设为 `true` |

## 静态代码与边缘安全守卫（`openrin check-guards`）

`openrin check-guards` 对生产源码（`packages`、`plugins`、`src` 与 `worker-hooks.ts`）执行零依赖静态检查，并对 `scripts/` 与 `tests/` 扫描 `.mjs` 文件：

```bash
openrin check-guards              # 检查当前工作区
openrin check-guards --cwd ./app  # 指定待检查的工作区目录
openrin check-guards --json       # 输出机器可读的 JSON 报告
```

| 规则 | 是否允许豁免 | 拦截内容 |
| :--- | :--- | :--- |
| `no-wait-until` | 是 | 生产代码中的 `waitUntil()` 调用（请改用 `TASK_QUEUE`） |
| `no-node-api-in-worker` | 是 | Worker 生产代码中静态/动态导入 Node 专属模块（`node:fs`、`node:child_process` 等）或 `bun:sqlite` |
| `no-raw-cache-scope-header` | 是 | 硬编码 `X-Rin-Cache-Scope` / `X-Rin-Cache-Defer-Sync` / `X-Rin-Skip-D1-Bookmark` / `X-Rin-Mirror-Deferred`（豁免 `cache-scope.ts`） |
| `no-island-inner-html` | 是 | `island*` / `islands/*` 脚本中的 `innerHTML`、`outerHTML`、`insertAdjacentHTML` |
| `no-password-name-attr` | 否 | JS 水合输入框上的 `name="password"` 属性 |
| `no-svg-html-sanitizer` | 是 | 将 SVG 参数传入 `sanitizeRenderedHtml(...)`（请改用 `sanitizeSvg`） |
| `no-empty-catch` | 是 | 无说明的静默空 `catch {}` 代码块（可在块内写 `catch { // 原因 }` 或使用 `allow-guard`） |
| `no-dummy-rate-limit-env` | 是 | 向 `*rateLimit*(...)` 传入空对象 `{}` 而非真实 `c.env` |
| `no-in-memory-rate-limit` | 否 | Worker 运行时中的内存限流/冷却/节流 `Map`/`Set` 或本地限频函数；请改用 Cloudflare 原生 `RATE_LIMITER` 绑定（`checkRateLimit(c.env, ...)`） |
| `no-bare-ui-style-import` | 否 | 宿主外壳之外的裸 `@import "@openrin/ui/styles/*.less"` |
| `no-tailwind-import` | 否 | `.less`、`.css` 或 Vue `<style>` 块中的 `@import "tailwindcss"` |
| `no-mjs-files` | 否 | `packages`、`plugins`、`src`、`scripts`、`tests` 下的任意 `*.mjs` 文件 |

对于允许豁免的规则，可在同行或紧邻上一行非空行标注 `// allow-guard:<rule>: <非空原因>`（或 `/* allow-guard:<rule>: <原因> */`）。

## 静态多语言分析（`openrin check-i18n`）

`openrin check-i18n` 内置零依赖静态分析器，扫描 TypeScript、TSX 与 Vue 单文件组件，在构建前自动拦截多语言隐患：

```bash
openrin check-i18n              # 自动识别 SDK 或应用仓库模式
openrin check-i18n --sdk        # 强制以 SDK Monorepo 模式检查
openrin check-i18n --cwd ./app  # 指定待检查的工作区目录
openrin check-i18n --json       # 输出机器可读的 JSON 报告
```

### 6 项核心检查

| 检查项 | 触发条件 | 修复或豁免方式 |
| :--- | :--- | :--- |
| **重复与跨层覆盖** | 词典/错误表/`admin.addMessages(...)` 内出现重复属性、同语种拆分文件键冲突，或跨层（SDK / 应用 / 插件）重复定义 | 删除重复键或改用插件独立命名空间前缀 |
| **语种对齐与缺失键** | 各语种（默认 `en`、`zh-CN`、`zh-TW`、`ja`）键集合不一致或值为空；源码中的静态 `t("...")`、`*.t("...")`、`*Key: "..."`（`labelKey`/`titleKey`/`descKey`/`descriptionKey`/`placeholderKey`/`emptyKey`/`subtitleKey`/`confirmKey`/`errorKey`）、`new AppError(..., "...")`（排除 `AppError.raw`）、`validateJson`、`validationErrorResponse`、`localizedErrorPayload`、`translateServerError` 未定义 | 在所有目标语种补齐对应非空翻译；动态拼接键改为显式静态分支或配置 `dynamicPatterns` |
| **冗余未使用键** | 工作区词典或插件 `admin.addMessages(...)` 中的键在非测试源码中未被引用 | 删除冗余键；动态前缀查表写入 `dynamicPatterns`，对外导出键或保留键写入 `exportedKeys` / `allowUnusedKeys` |
| **占位符一致性** | 任一语种文案中的 `{{name}}` 或 `{name}` 占位符集合与基准语种（`en`）不一致 | 对齐各语种占位符名称与数量 |
| **插件清单多语言（`manifest-i18n`）** | 根目录、`packages/*`、`plugins/*` 的 `rin.plugin.json` 缺少非基准语种（`zh-CN`、`zh-TW`、`ja`）的 `name`（或顶层非空时的 `description`） | 在 `rin.plugin.json` 的 `i18n` 字段中补齐对应语种非空文案 |
| **声明式 Schema 多语言（`schema-i18n`）** | `ThemeSettingsSchema`、`ThemeMetadata`、`PluginConfigSchema`、`AdminResourceSpec`（`resources.register` / `defineAdminResource`）、`NotificationEventDefinition`（`registerEvent`）、`NotificationProviderDefinition`（`registerProvider`）缺失标签、描述、占位符、选项、列/筛选/操作或四语种 `defaultTemplates` 翻译 | 为对应声明补充完整 `i18n` 字段及四语种 `defaultTemplates` |

<details>
<summary>展开配置文件参考（<code>i18n-check.config.json</code> 或 <code>rin.config.ts</code>）</summary>

可在工作区根目录添加 `i18n-check.config.json`（或在 `rin.config.ts` 中配置 `i18nCheck` 字段）：

```json
{
  "locales": ["en", "zh-CN", "zh-TW", "ja"],
  "dynamicPatterns": [
    "^adminModules\\.mod_",
    "^adminUsers\\.role_",
    "^adminThemes\\.(name_|field_|fieldDesc_|opt_)"
  ],
  "exportedKeys": ["nav.home", "nav.admin"],
  "allowUnusedKeys": [],
  "extraDictionaryPaths": [],
  "scanDirs": ["packages", "plugins"]
}
```

| 配置项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `mode` | `"sdk" \| "app"` | 自动检测 | 存在 `packages/i18n/src/dictionaries` 时为 `"sdk"`，否则为 `"app"` |
| `locales` | `readonly string[]` | `["en", "zh-CN", "zh-TW", "ja"]` | 参与对齐与占位符检查的目标语种 |
| `dynamicPatterns` | `readonly string[]` | `[]` | 合法动态前缀查表的显式正则列表 |
| `exportedKeys` | `readonly string[]` | `[]` | SDK 导出供下游应用消费的键（豁免未使用检查） |
| `allowUnusedKeys` | `readonly string[]` | `[]` | 显式豁免未使用检查的键列表 |
| `extraDictionaryPaths` | `readonly string[]` | `[]` | 额外纳入分析的词典目录或语种映射文件路径 |
| `scanDirs` | `readonly string[]` | 存在的 `packages`、`plugins`、`src`、`apps` | 源码调用点与内联注册扫描目录 |

</details>
