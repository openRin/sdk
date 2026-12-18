# OpenRin CLI 指南

`@openrin/cli` 提供 `openrin` 可执行命令，统一负责 OpenRin 应用的插件同步、多目标代码生成（含 AOT 分发表）、管理后台与 Worker 打包、本地开发以及 Cloudflare Workers 自动化部署。

## 命令一览

```bash
openrin sync                           # 解析插件清单并生成 .rin/generated/*
openrin build                          # sync + 构建 Admin SPA + 构建 Web 客户端与 Worker
openrin dev                            # build + 启动 wrangler dev（默认端口 4321）
openrin dev --admin                    # sync + 启动 Admin Vite 热更新服务（默认端口 4322，代理 /api）
openrin deploy                         # 同步构建、自动创建 D1/Queue、保留远端绑定并部署 Worker
openrin check-i18n [--sdk] [--cwd dir] # 静态多语言检查（重复键、语种对齐、缺失/冗余键、占位符一致性）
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
| `RIN_VERSION` | 可选发布通道（`release`、`rc`、`alpha`、`nightly`）或锁定语义化版本号，会写入 `BUNDLED_BUILD_INFO.releaseChannel`（`main` 分支的 `dev` 仅从源码构建，不发布至 npm） |
| `GITHUB_TOKEN` | 下载私有 GitHub 插件仓库压缩包时使用的认证 Token |

### 支持的插件 Spec 语法

| 语法类型 | 示例 | 解析规则 |
| :--- | :--- | :--- |
| **npm 作用域包** | `@openrin/plugin-auth` | 通过 `node_modules` 解析 `rin.plugin.json`，生成 `${pkg}/server`、`${pkg}/admin`、`${pkg}/ssr`、`${pkg}/migrations`、`config-schema` 导入 |
| **工作区插件** | `plugins/entries` 或 `builtin:db-migrator` | 解析工作区下 `plugins/<id>` 目录 |
| **本地目录** | `local:../my-plugin` 或 `file:./vendor/theme` | 复制到 `.rin-plugins/plugin-<n>`（自动忽略 `node_modules`、`.git`、`dist`） |
| **GitHub 仓库** | `owner/repo`、`owner/repo#v1.0.0`、`owner/repo@main`、`owner/repo/subpath#ref`、`https://github.com/owner/repo/tree/main/packages/foo` | 下载 GitHub tarball 并解压至 `.rin-plugins/plugin-<n>` |

> 社区插件的客户端岛屿键会自动加命名空间前缀 `${pluginId}:${islandName}`，避免与内置插件冲突。

### 构建期 CSS 导入守卫

在 `openrin sync`（扫描插件/主题声明的 `styles` 文件）与 `openrin build`（覆盖 Web 与 Admin 构建中的所有 `.less` 文件和 `.vue` `<style>` 块）阶段，`@openrin/cli` 会自动拦截针对 `@openrin/ui/styles/(index|tokens|prose|reset|primitives|controls|feedback).less` 的裸 `@import`。由于宿主样式（`@openrin/web-host` 与 `@openrin/admin-app`）已经统一加载 `@openrin/ui/styles/index.less`，插件与主题应直接使用 CSS 自定义属性（`var(--rin-*)`）以防样式重复打包与层叠冲突（若确实需要 Less 引用语义，请显式使用 `@import (reference)`）。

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

## 静态多语言分析（`openrin check-i18n`）

`openrin check-i18n` 内置零依赖静态分析器，扫描 TypeScript、TSX 与 Vue 单文件组件，在编译与校验阶段自动拦截多语言隐患：

```bash
openrin check-i18n              # 自动识别 SDK 或应用仓库模式
openrin check-i18n --sdk        # 强制以 SDK Monorepo 模式检查
openrin check-i18n --cwd ./app  # 指定待检查的工作区目录
openrin check-i18n --json       # 输出机器可读的 JSON 报告
```

### 核心检查项

1. **重复键与跨层覆盖（Duplicated Keys）**：
   - 文件内重复属性：定位词典文件、错误表及 `admin.addMessages(...)` 对象字面量中重复定义的键与精确行号。
   - 同语种跨文件冲突：捕获同一语种拆分子文件（如 `dictionaries/en/*.ts`）中重复定义的扁平键。
   - 跨层覆盖冲突：检测不同词典层（`@openrin/i18n`、`@openrin/admin-runtime`、应用词典、插件 `admin.addMessages(...)`）之间的重复定义。
2. **语种对齐与缺失键（Missing Keys & Locale Parity）**：
   - 校验每个工作区词典层在全部语种（默认 `en`、`zh-CN`、`zh-TW`、`ja`）中定义完全一致且非空的键集合。
   - 校验源码中所有静态 `t("...")`、`*.t("...")`、`*Key: "..."`（`labelKey`、`titleKey`、`descKey`、`descriptionKey`、`placeholderKey`、`emptyKey`、`subtitleKey`、`confirmKey`、`errorKey`）、`new AppError(..., "...")`（排除 `AppError.raw`）、`validateJson`、`validationErrorResponse`、`localizedErrorPayload` 与 `translateServerError` 调用点均存在对应定义。
3. **冗余未使用键（Unused Keys）**：
   - 检查工作区自有词典与插件 `admin.addMessages(...)` 中从未在非测试源码中被引用的键，除非命中显式声明的 `dynamicPatterns` 正则或列入 `exportedKeys` / `allowUnusedKeys`。
4. **占位符一致性（Placeholder Parity）**：
   - 提取所有语种文案中的 `{{name}}` 与 `{name}` 插值占位符，确保与基准语种（`en`）完全一致。
5. **插件清单多语言（`manifest-i18n`）**：
   - 扫描根目录、`packages/*` 与 `plugins/*` 中的 `rin.plugin.json`，要求 `i18n` 中为每个非基准语种（`zh-CN`、`zh-TW`、`ja`）提供非空 `name`（以及当顶层 `description` 非空时提供非空 `description`）。
6. **声明式 Schema 多语言（`schema-i18n`）**：
   - 扫描 `ThemeSettingsSchema`、`ThemeMetadata`、`PluginConfigSchema`、`AdminResourceSpec`（`resources.register(...)` / `defineAdminResource(...)`）、`NotificationEventDefinition`（`registerEvent(...)`）与 `NotificationProviderDefinition`（`registerProvider(...)`），校验字段标签、描述、自然语言占位符、下拉选项、资源列/筛选/操作及通知事件四语种 `defaultTemplates` 的完整翻译。

### 配置文件（`i18n-check.config.json` 或 `rin.config.ts`）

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
