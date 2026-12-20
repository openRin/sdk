# 模块与社区插件部署

`@openrin/plugin-modules`（插件 ID：`modules`，锁定启用）提供管理后台中的 **功能模块** 三标签工作台，支持模块启停、插件可视化配置、孤立数据清理以及基于 GitHub App Manifest 的社区插件免命令行部署。


## 界面预览

![功能模块管理页：内置模块开关与扩展插件列表](/screenshots/admin-modules.webp)

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `modules` |
| **Package** | `@openrin/plugin-modules` |
| **锁定状态** | `"locked": true`、`"defaultEnabled": true` |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts` |
| **声明路由 / 依赖** | `/v1/admin/plugins`；`inject: ["router"]` |
| **配置存储（`site_settings`）** | `plugins.github_app`（非公开）、`modules.states`（公开）、`plugins.configs`（非公开） |

## 插件如何接入配置弹窗与数据清理

只需在插件清单中声明 `configSchema`（以及可选的 `onUninstall` 钩子），即可自动获得 **管理后台 → 功能模块** 的配置表单与安全数据清理能力：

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
  { key: "maxItems", label: "Max Items", type: "number", defaultValue: 20, min: 1, max: 100 },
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

## 后台工作台功能（`/modules`）

注册至导航分组 `system`（`order: 10`，`adminOnly: true`），同时保留 `/modules/deploy` 兼容路由（自动规范化至 `/modules?tab=deploy` 并保留 `gh_app` 回调参数）：

- **三标签页工作台**：在 **内置模块**、**社区插件** 与 **部署与更新**（`?tab=builtin|community|deploy`）之间平滑切换，展示运行状态、锁定标识、依赖关系与一键启停开关。
- **Schema 配置弹窗**：按插件 `configSchema` 动态渲染配置表单，自动脱敏并在留空时保留原有密钥。
- **安全数据清理**：清理前预览受影响的表行数、KV 键数与迁移记录，二次确认后执行 `onUninstall` 并删除孤立数据。
- **GitHub App 部署与插件仓库管理**：提供零命令行连接向导、社区插件仓库列表（同步 `RIN_PLUGINS`）与一键触发重新部署，连接配置默认折叠以保持界面清爽。
- **发布通道与版本管理**：顶部单行摘要默认折叠，展开后可切换 2 个主 npm 通道（`release`、`nightly`；历史 `rc`、`alpha` 自动归一为 `release` 并在 npm 上单调同步）、源码主干 `dev` 通道（弹出风险与 D1 备份确认弹窗）或锁定精确版本号，一键写入 `RIN_VERSION` 并可选触发部署。

> [!NOTE]
> **GitHub App 回调地址**：一键创建时会自动按当前后台 Origin 填充；若日后更换自定义域名，请在 GitHub App 设置中同步更新：
> - **App 创建回调（Redirect URL）**：`https://blog.example.com/api/v1/admin/plugins/github-app/callback`
> - **安装完成回调（Setup URL）**：`https://blog.example.com/api/v1/admin/plugins/github-app/install-callback`

## 参考：内部 API 路由与源码目录

<details>
<summary>展开 12 个 GitHub App 部署路由与 4 个运行时内核路由</summary>

#### 1. 由 `@openrin/plugin-modules` 注册的部署路由（`/api/v1/admin/plugins`）

全部要求 `requirePermission("site:manage")`，写操作自动附加 `X-Rin-Cache-Scope: none`：

| 方法与路径 | 说明 |
| :--- | :--- |
| `POST /api/v1/admin/plugins/github-app/manifest` | 生成 GitHub App Manifest 表单载荷与 10 分钟防 CSRF `rin_gh_app_state` Cookie，支持个人账号或组织（`org`） |
| `GET /api/v1/admin/plugins/github-app/callback` | 换取 App ID、Slug 与私钥 PEM，保存至 `site_settings` 并跳转 `/admin/modules?tab=deploy&gh_app=created` |
| `GET /api/v1/admin/plugins/github-app/install-callback` | 绑定 `installation_id`，自动探测仓库、分支与 Workflow，跳转 `/admin/modules?tab=deploy&gh_app=installed` |
| `POST /api/v1/admin/plugins/github-app/sync-installations` | 手动重新同步 GitHub App 安装信息及仓库 `RIN_PLUGINS` 变量 |
| `DELETE /api/v1/admin/plugins/github-app` | 解除 GitHub App 绑定并重置配置 |
| `GET /api/v1/admin/plugins/status` | 查询部署状态与 `RIN_PLUGINS`；传 `?refresh=1`（及可选 `repo=...`）刷新仓库/分支/Workflow 与最近构建状态 |
| `PATCH /api/v1/admin/plugins/target` | 切换目标仓库（`repoFullName`）、分支（`defaultBranch`）与 Workflow 文件（`workflowFile`） |
| `PUT /api/v1/admin/plugins/repos` | 校验并规范化社区插件仓库列表，写入 GitHub 变量 `RIN_PLUGINS` 并标记 `pendingDeploy: true` |
| `POST /api/v1/admin/plugins/deploy` | 通过 GitHub API 触发 `workflow_dispatch` 重新构建部署 |
| `GET /api/v1/admin/plugins/deploy-status` | 轮询最近一次 Workflow Run 的执行状态与链接 |
| `GET /api/v1/admin/plugins/release-channels` | 返回当前构建版本、`RIN_VERSION` 与 npm 通道（`release`、`nightly` 及兼容别名 `rc`、`alpha`）最新版本；`?refresh=1` 强制刷新 5 分钟缓存 |
| `PUT /api/v1/admin/plugins/version` | 校验通道（`release`、`nightly`、`dev`；`rc`、`alpha` 自动归一为 `release`）或精确版本号，写入 `RIN_VERSION` 并支持 `deploy: true` 触发重部署 |

#### 2. 由 `@openrin/server` 宿主协同提供的运行时插件接口

- `GET /api/v1/admin/plugins/runtime`：返回所有已打包插件与主题的运行时快照及已卸载插件遗留的 `orphans` 列表。
- `PATCH /api/v1/admin/modules`：批量切换模块开关（锁定插件返回 `403 settings.moduleLocked`），开启含迁移插件时自动执行迁移。
- `PUT /api/v1/admin/plugins/:id/config`：按 `configSchema` 校验并保存配置（留空 `secret` 保留旧密钥），递增 `cacheEpoch` 并 `reconcile`。
- `GET /api/v1/admin/plugins/:id/purge-preview` / `DELETE /api/v1/admin/plugins/:id/data`：预览并彻底清理已禁用或孤立插件的数据（触发 `onUninstall`，删除 `ownedTables`、`plugin_kv`、`plugins.configs` 与迁移记录）。

</details>

<details>
<summary>展开源码目录结构</summary>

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
    │   ├── npm-dist-tags.ts              # npm dist-tag 解析与 5 分钟缓存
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

</details>
