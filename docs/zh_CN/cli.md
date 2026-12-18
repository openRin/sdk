# OpenRin CLI 指南

`@openrin/cli` 提供 `openrin` 可执行命令，统一负责 OpenRin 应用的插件同步、多目标代码生成（含 AOT 分发表）、管理后台与 Worker 打包、本地开发以及 Cloudflare Workers 自动化部署。

## 命令一览

```bash
openrin sync          # 解析插件清单并生成 .rin/generated/*
openrin build         # sync + 构建 Admin SPA + 构建 Web 客户端与 Worker
openrin dev           # build + 启动 wrangler dev（默认端口 4321）
openrin dev --admin   # sync + 启动 Admin Vite 热更新服务（默认端口 4322，代理 /api）
openrin deploy        # 同步构建、自动创建 D1/Queue、保留远端绑定并部署 Worker
```

### 各命令产物路径

- `.rin/generated/`：`openrin sync` 生成的虚拟入口（`worker-entry.ts`、`admin-entry.ts`、`admin-index.html`、`islands-boot.ts`、`server-plugins.ts`、`ssr-plugins.ts`、`admin-plugins.ts`、`islands.ts`、`api-dispatch.ts`、`plugin-assets.json`、`main.less`、`enhancer.ts`）。
- `.rin/dist/admin/`：Vue 3 管理后台 SPA 产物。
- `.rin/dist/web/client/`：前端静态资源、主题/插件样式、岛屿脚本、内嵌 `/admin/` 与 `_headers`。
- `.rin/dist/web/server/`：ESModule 代码分割后的 Worker 产物（`index.js`、`chunks/*`）及最终 `wrangler.json`。
- `.rin/.wrangler/state/`：`openrin dev` 持久化本地 D1/Queue 状态目录。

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
| `bindings` | `readonly HealthBindingKey[]` | — | 额外声明的 Cloudflare 绑定键（`db`、`r2`、`siteMirror`、`queue`、`images`、`rateLimiter`、`ai`、`analyticsEngine`），会合并生成到 `DECLARED_BINDINGS` 供 `/api/v1/health` 返回 |
| `adminTitle` | `string` | `"Rin Admin"` | 内嵌管理后台 HTML 的 `<title>` |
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
| `GITHUB_TOKEN` | 下载私有 GitHub 插件仓库压缩包时使用的认证 Token |

### 支持的插件 Spec 语法

| 语法类型 | 示例 | 解析规则 |
| :--- | :--- | :--- |
| **npm 作用域包** | `@openrin/plugin-auth` | 通过 `node_modules` 解析 `rin.plugin.json`，生成 `${pkg}/server`、`${pkg}/admin`、`${pkg}/ssr`、`${pkg}/migrations`、`config-schema` 导入 |
| **工作区插件** | `plugins/entries` 或 `builtin:db-migrator` | 解析工作区下 `plugins/<id>` 目录 |
| **本地目录** | `local:../my-plugin` 或 `file:./vendor/theme` | 复制到 `.rin-plugins/plugin-<n>`（自动忽略 `node_modules`、`.git`、`dist`） |
| **GitHub 仓库** | `owner/repo`、`owner/repo#v1.0.0`、`owner/repo@main`、`owner/repo/subpath#ref`、`https://github.com/owner/repo/tree/main/packages/foo` | 下载 GitHub tarball 并解压至 `.rin-plugins/plugin-<n>` |

> 社区插件的客户端岛屿键会自动加命名空间前缀 `${pluginId}:${islandName}`，避免与内置插件冲突。

## AOT 分发代码生成（`api-dispatch.ts`）

为了避免每次 API 冷启动都加载全部插件，CLI 的 `generateApiDispatchSource` 会根据所有插件的 `serverCapabilities` 在构建期编译出一份零正则、基于路径分段 `switch` 树和位掩码的 `.rin/generated/api-dispatch.ts`：

- **`resolveRoutePluginIds(path)`**：跳过可选 `/api` 前缀后，按静态分段字典树匹配需要激活的插件 ID（当插件数量 > 30 时自动切换为 `BigInt` 位掩码）。
- **`isPublicReadPath(path)`**：根据 `publicReadRoutes`（以及内置 `/v1/health`、`/v1/site`）生成布尔字典树，供快速路径判断是否允许匿名公开读。
- **服务闭包自动展开**：解析 `providesServices` 与 `requiresServices` 构建有向依赖图，任何命中消费方路由/事件的位掩码都会自动并入其全部传递依赖提供方。
- **能力服务映射**：
  - `services` 包含 `"mcp"` → 自动注册 `/mcp` 路由命中；
  - `"resources"` → 自动注册 `/v1/admin/resources`；
  - `"notifier"` → 自动注册 `/v1/admin/notifications`；
  - `"cron"` / `"queue"` / `"email"` → 分别加入 `API_CRON_PLUGIN_IDS`、`API_QUEUE_PLUGIN_IDS`、`API_EMAIL_PLUGIN_IDS`；
  - `"middleware"` / `"markdown"` 或未声明 `serverCapabilities` → 标记为全局常驻（`root.mask` / `API_ALWAYS_ACTIVE_PLUGIN_IDS`）。
- **`API_EVENT_SUBSCRIBERS`**：按 `events` 建立事件名到订阅插件 ID 列表的静态映射（`"*"` 视为常驻）。
- **`DECLARED_BINDINGS`（`server-plugins.ts`）**：自动汇总 `"db"`、使用 `queue` 服务的插件、插件 `serverCapabilities.bindings`、`wrangler.jsonc`/`wrangler.json` 中未注释的绑定以及 `rin.config.ts` 的 `bindings`，按 `HEALTH_BINDING_KEYS` 规范顺序导出并透传给 `/api/v1/health`。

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

在 Cloudflare 控制台中手动添加的 R2、KV、Workers AI、Email Sending 等绑定通常不存在于代码仓库的 `wrangler.jsonc` 中。若设置了 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`，`openrin deploy` 会在部署前拉取远端 Worker 的现有绑定列表，并由 `mergeRemoteBindingsIntoWranglerConfig` 自动合并进 `.rin/dist/web/server/wrangler.json`（不覆盖本地已声明的同名绑定），支持的绑定类型包括：

`r2_bucket`、`kv_namespace`、`d1`、`queue`、`service`、`ai`、`browser`、`images`、`version_metadata`、`hyperdrive`、`vectorize`、`analytics_engine`、`mtls_certificate`、`send_email`、`durable_object_namespace`、`secrets_store_secret`、`ratelimit`。

部署命令还会附带 `--keep-vars`，保护你在控制台设置的环境变量与 Secrets。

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
