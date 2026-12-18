# 模块与社区插件部署

`@openrin/plugin-modules`（插件 ID：`modules`）提供管理后台中的 **功能模块** 控制面板，以及基于 GitHub App Manifest 流程的社区插件免命令行安装与一键触发重部署能力。它与 `@openrin/server` 内置的运行时插件管理接口无缝协作，完整覆盖模块启停、Schema 表单配置、孤立数据清理以及 GitHub Actions `RIN_PLUGINS` 变量同步。

## 用途与启用时机

- **何时启用**：任何支持模块化开关、插件动态配置或从后台安装社区插件/主题的应用都应启用。
- **锁定状态**：在 `rin.plugin.json` 中标记为 `"locked": true`、`"defaultEnabled": true`。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `modules` |
| **Package** | `@openrin/plugin-modules` |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts` |
| **声明路由（`serverCapabilities.routes`）** | `/v1/admin/plugins` |
| **注入依赖（`inject`）** | `router` |

### 服务端 API 路由

#### 1. 由 `@openrin/plugin-modules` 注册的 GitHub App 部署路由（`/api/v1/admin/plugins`）

全部要求 `requirePermission("site:manage")`，写操作自动附加 `X-Rin-Cache-Scope: none`：

| 方法与路径 | 说明 |
| :--- | :--- |
| `POST /api/v1/admin/plugins/github-app/manifest` | 生成 GitHub App Manifest 表单载荷与 10 分钟防 CSRF `rin_gh_app_state` Cookie，支持个人账号或组织（`org`）创建 |
| `GET /api/v1/admin/plugins/github-app/callback` | 接收 GitHub 回调 `code`，换取 App ID、Slug 与私钥 PEM，保存至 `site_settings` 并跳转回 `/admin/modules?tab=deploy&gh_app=created` |
| `GET /api/v1/admin/plugins/github-app/install-callback` | 绑定 GitHub App `installation_id`，自动探测仓库、分支与部署 Workflow 文件并跳转回 `/admin/modules?tab=deploy&gh_app=installed` |
| `POST /api/v1/admin/plugins/github-app/sync-installations` | 手动重新同步 GitHub App 安装信息及仓库 `RIN_PLUGINS` 变量 |
| `DELETE /api/v1/admin/plugins/github-app` | 解除 GitHub App 绑定并重置配置 |
| `GET /api/v1/admin/plugins/status` | 查询部署状态与当前 `RIN_PLUGINS` 列表；传入 `?refresh=1`（及可选 `repo=...`）时同时刷新可选仓库、分支、Workflow 与最近一次构建状态 |
| `PATCH /api/v1/admin/plugins/target` | 切换部署目标仓库（`repoFullName`）、分支（`defaultBranch`）与 Workflow 文件（`workflowFile`） |
| `PUT /api/v1/admin/plugins/repos` | 校验并规范化社区插件仓库列表，直接写入 GitHub 仓库变量 `RIN_PLUGINS` 并标记 `pendingDeploy: true` |
| `POST /api/v1/admin/plugins/deploy` | 通过 GitHub API 触发 `workflow_dispatch`，自动重新构建并部署包含新插件的 Worker |
| `GET /api/v1/admin/plugins/deploy-status` | 轮询最近一次 Workflow Run 的执行状态与结果链接 |
| `GET /api/v1/admin/plugins/release-channels` | 返回当前构建版本、已配置的 `RIN_VERSION` 与 4 个 npm 发布通道（`release`、`rc`、`alpha`、`nightly`）的最新版本；源码通道 `dev` 不读取 npm dist-tag；传入 `?refresh=1` 可强制刷新 5 分钟缓存 |
| `PUT /api/v1/admin/plugins/version` | 校验目标发布通道（`release`、`rc`、`alpha`、`nightly`、`dev`）或精确语义化版本号，写入 `RIN_VERSION` 仓库变量，并支持 `deploy: true` 立即触发重部署 |

> **GitHub App 回调地址说明**：通过后台一键创建时，GitHub App Manifest 会自动按当前管理后台的访问域名（Origin）填充以下两个回调地址；若后续更换了自定义域名，需在 GitHub App 设置中同步更新：
> - **App 创建回调（Redirect URL）**：`https://blog.example.com/api/v1/admin/plugins/github-app/callback`
> - **安装完成回调（Setup URL）**：`https://blog.example.com/api/v1/admin/plugins/github-app/install-callback`

> **发布通道说明**：npm 仅分发 4 个发布通道（`release`、`rc`、`alpha`、`nightly`）；最前沿的 `dev` 通道直接从 `main` 分支源码构建（不发布至 npm），在后台切换至 `dev` 时会强制弹出稳定性与数据安全风险提示弹窗。

#### 2. 由 `@openrin/server` 宿主协同提供的运行时插件接口

`ModulesPage.vue` 同时调用以下宿主内核端点完成模块管理：

- `GET /api/v1/admin/plugins/runtime`：返回所有已打包插件与主题的运行时快照（状态、依赖服务、`ownedTables`、待执行迁移、`configSchema`、脱敏 `config`）及已卸载插件遗留的 `orphans` 列表。
- `PATCH /api/v1/admin/modules`：批量切换模块开关（锁定插件返回 `403 settings.moduleLocked`），开启包含迁移的插件时自动执行对应迁移。
- `PUT /api/v1/admin/plugins/:id/config`：按插件 `configSchema` 校验并保存配置（留空 `secret` 自动保留旧密钥），递增 `cacheEpoch` 并重新调和（`reconcile`）。
- `GET /api/v1/admin/plugins/:id/purge-preview` / `DELETE /api/v1/admin/plugins/:id/data`：预览并彻底清理已禁用或孤立插件的数据（触发 `onUninstall`，删除 `ownedTables`、`plugin_kv`、`plugins.configs` 与迁移记录）。

## 数据库表与迁移

无独立数据库表或迁移。配置存储在内核 `site_settings` 表中：

- `SETTING_KEYS.PLUGIN_DEPLOY_CONFIG`（`plugins.github_app`，非公开）：保存 GitHub App 凭据、安装绑定与最近一次部署记录；
- `SETTING_KEYS.MODULES_STATES`（`modules.states`，公开）：模块开关覆盖表；
- `SETTING_KEYS.PLUGIN_CONFIGS`（`plugins.configs`，非公开）：各插件的 Schema 配置值。

## 后台界面、路由与导航贡献

- **路由 & 导航**：注册 `/modules`（路由名 `modules`，`adminOnly: true`，导航分组 `system`，`order: 10`）统一三标签工作台（`?tab=builtin|community|deploy`），同时保留 `/modules/deploy` 兼容路由（自动规范化至 `/modules?tab=deploy` 并完整保留 `gh_app` 回调参数）。
- **核心交互组件**：
  - `ModulesPage.vue` & `ModulePluginRow.vue`：三标签页工作台（**内置模块**、**社区插件**、**部署与更新**），展示插件与主题状态、锁定徽章、依赖信息与开关，并在同一页面内平滑切换至部署面板；
  - `PluginConfigDialog.vue`：基于插件 `configSchema` 自动渲染配置表单（支持密钥脱敏与保留）；
  - `PluginPurgeDialog.vue`：展示待清理的表行数、KV 键数与迁移记录，二次确认后清理；
  - `PluginDeployPanel.vue`、`PluginRepoList.vue`、`GitHubConnectionCard.vue` & `plugin-deploy/*`：内嵌于 **部署与更新** 标签页的部署面板，采用默认折叠的渐进式披露（发布通道与连接设置默认折叠），提供零命令行分步向导（`PluginSetupStepper.vue`）、社区插件仓库列表（`RIN_PLUGINS`）与一键触发重新部署；
  - `ReleaseChannelSection.vue`、`DevChannelWarningDialog.vue` & `use-release-channel.ts`：单行摘要头部（默认折叠）展示当前版本、所选通道与更新/源码构建状态；展开后可切换 4 个 npm 发布通道（`release`、`rc`、`alpha`、`nightly`）、源码主干 `dev` 通道（切换前弹出不稳定与 D1 数据备份风险提示弹窗）或锁定精确版本号，并保存或一键部署 `RIN_VERSION`。

## 其他插件如何扩展或集成

只需在你的插件清单中声明 `configSchema`（以及可选的 `onUninstall` 钩子），即可自动获得 **管理后台 → 功能模块** 的可视化配置弹窗与安全数据清理能力：

```json
// plugins/my-plugin/rin.plugin.json
{
  "manifestVersion": 2,
  "id": "my-plugin",
  "kind": "plugin",
  "name": "My Plugin",
  "server": "./src/server.ts",
  "configSchema": "./src/config-schema.ts"
}
```

```ts
// plugins/my-plugin/src/config-schema.ts
import type { PluginConfigSchema } from "@openrin/plugin-kernel/schema";

const schema: PluginConfigSchema = [
  { key: "apiEndpoint", label: "API Endpoint", type: "url", required: true },
  { key: "apiKey", label: "API Key", type: "secret" },
  { key: "maxItems", label: "Max Items", type: "number", default: 20, min: 1, max: 100 },
];

export default schema;
```

```ts
// plugins/my-plugin/src/server.ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "my-plugin",
  apply(ctx, config) {
    // config 已按 configSchema 自动填充默认值并校验
    ctx.logger.info("Loaded config", { maxItems: config.maxItems });
  },
  async onUninstall({ kv }) {
    // 管理员点击 Purge 时触发，可在此执行额外清理
    await kv.delete("cached-state");
  },
});
```

## 源码目录结构

```text
packages/plugin-modules/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                         # Server 入口：懒加载 /v1/admin/plugins 部署路由
    ├── admin.ts                          # Admin 入口：注册 /modules 与 /modules/deploy 路由及导航
    ├── deploy/
    │   ├── plugin-deploy.ts              # 权限与缓存作用域包装
    │   ├── deploy-manifest-routes.ts     # GitHub App Manifest 创建、回调与同步
    │   ├── deploy-sync-routes.ts         # status / target / repos / deploy / deploy-status
    │   ├── deploy-version-routes.ts      # release-channels / version（RIN_VERSION）路由
    │   ├── npm-dist-tags.ts              # 4 通道 npm dist-tag 解析与 5 分钟缓存
    │   ├── deploy-store.ts               # site_settings(plugins.github_app) 持久化
    │   ├── github-app.ts                 # 聚合导出
    │   ├── github-app-auth.ts            # RS256 JWT 签发与 Installation Token
    │   ├── github-app-api.ts             # GitHub API 请求与 RIN_PLUGINS / RIN_VERSION 变量读写
    │   └── github-app-workflows.ts       # 分支/Workflow 发现与 workflow_dispatch
    ├── admin/
    │   ├── ModulesPage.vue
    │   ├── ModulePluginRow.vue
    │   ├── PluginConfigDialog.vue
    │   ├── PluginPurgeDialog.vue
    │   ├── PluginDeployPanel.vue
    │   ├── PluginRepoList.vue
    │   ├── GitHubConnectionCard.vue
    │   ├── ReleaseChannelSection.vue
    │   ├── deploy-api.ts
    │   ├── use-modules-page.ts
    │   ├── use-plugin-deploy.ts
    │   ├── use-plugin-deploy-actions.ts
    │   ├── use-release-channel.ts
    │   ├── modules-page.less
    │   └── plugin-deploy.less
    └── plugin-deploy/
        ├── AddPluginRepoDialog.vue
        ├── DeployTargetDialog.vue
        ├── DevChannelWarningDialog.vue
        ├── GitHubAppCreateDialog.vue
        ├── PluginSetupStepper.vue
        └── helpers.ts
```
