# Admin Console

`@openrin/plugin-admin-console`（插件 ID：`admin-console`）是管理后台 SPA 的基础控制台插件，负责注册首页仪表盘、站点常规设置页与待执行迁移提醒，并向所有插件开放 `dashboard:widgets` 与 `settings:sections` 扩展插槽。


## 界面预览

![管理后台概览仪表盘与侧边栏导航框架](/screenshots/admin-dashboard.webp)

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `admin-console` |
| **Package** | `@openrin/plugin-admin-console` |
| **锁定状态** | `"locked": true`、`"defaultEnabled": true`（仅前端 `admin` 入口） |
| **注入依赖** | `inject: ["admin"]`（`@openrin/plugin-kernel/admin` 的 `AdminRegistryService`） |
| **消费的后端接口** | 由 `@openrin/server` 提供：`GET /v1/health`、`GET /v1/site`、`GET/PATCH /v1/admin/settings`、`GET /v1/admin/migrations`、`POST /v1/admin/migrations/apply`、`/v1/admin/tasks/*` |
| **数据库表** | 无自有表；常规站点配置保存在内核 `site_settings` 表，后台任务账本保存在内核 `background_jobs` 表（`0003_background_jobs.sql`） |

## 其他插件如何扩展或集成

### 1. 向仪表盘添加管理员卡片（`dashboard:widgets`）

该插槽仅对 `sessionState.user?.role === "admin"` 渲染：

```ts
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import MyMetricsWidget from "./admin/MyMetricsWidget.vue";

export default defineAdminPlugin({
  id: "my-metrics",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addSlot("dashboard:widgets", {
        id: "my-metrics:summary",
        component: MyMetricsWidget,
        order: 30,
      }),
    );
  },
});
```

### 2. 向站点设置页挂载配置区（`settings:sections`）

前端在 `admin.ts` 注册 `settings:sections` 插槽（接收 `props.form: SettingsFormState`），服务端在 `server.ts` 使用 `@openrin/server/settings` 的 `createJsonSettingsSection` 注册配置段并接入 `admin:settings-sections` 瀑布事件：

```ts
// admin.ts
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import MySettingsSection from "./admin/MySettingsSection.vue";

export default defineAdminPlugin({
  id: "my-feature",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "my-feature-settings",
        component: MySettingsSection,
        order: 60,
      }),
    );
  },
});
```

```ts
// server.ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { createJsonSettingsSection } from "@openrin/server/settings";

interface MyFeatureSettings {
  enabled: boolean;
  apiKey?: string;
}

const myFeatureSection = createJsonSettingsSection<MyFeatureSettings>({
  id: "myFeature",
  key: "my_feature.config",
  defaults: { enabled: false, apiKey: "" },
  isPublic: false,
  secretField: "apiKey", // 留空保存时自动保留原密钥
});

export default defineServerPlugin({
  id: "my-feature",
  apply(ctx) {
    ctx.on("admin:settings-sections", (sections) => [...sections, myFeatureSection]);
  },
});
```

> [!TIP]
> `createJsonSettingsSection` 还支持可选的 `toAdmin`（脱敏转换）、`fromInput`（输入校验与归一化）和 `afterWrite`（写后钩子）。

## 后台路由与内置插槽

### 路由与侧边栏导航

| 路由名 | 路径 | 导航分组 / 排序 | 权限要求 | 页面职责 |
| :--- | :--- | :--- | :--- | :--- |
| `dashboard` | `/`（`path: ""`） | `overview` / `1` | 登录用户 | 展示系统健康状态（版本号、`RENDER_VERSION`）、Cloudflare 绑定状态、已启用模块徽章及 `dashboard:widgets` 插槽 |
| `tasks` | `/tasks` | `system` / `35` | 登录用户（按 `permission` 过滤） | 统一后台任务与缓存状态页：支持状态筛选、分页、防抖倒计时立即执行、协作式取消、安全重试、错误详情查看与 `tasks:cache-panel` 插槽 |
| `settings` | `/settings` | `system` / `40` | `adminOnly: true` | 托管聚合站点设置表单（`PluginSlot("settings:sections")`）与底部 `AdminFloatingBar` 保存条；保存后派发 `rin:settings-saved` 事件 |

### 贡献的内置插槽组件

| 目标插槽 | 注册 ID | 排序 | 说明 |
| :--- | :--- | :--- | :--- |
| `settings:sections` | `general-settings` | `1` | 站点名称、简介、图标（存在 `media` 模块时支持裁剪上传与复用管理员头像）、默认/启用语言、站点时区（`i18n.timezone`）与可折叠 CORS 源配置 |
| `settings:sections` | `navigation-settings` | `2` | 显式站点导航配置（持久化至 `site.navigation`）：排序、显隐、多语言改名、内联 SVG/图片图标、桌面端仅图标与悬停提示，以及添加自定义链接 |
| `shell:notices` | `system-notices` | `10` | 管理员登录且检测到未执行 D1 迁移（`migrationState.pending.length > 0`）时展示顶部警告条与一键执行按钮 |
| `root:overlay` | `unified-task-overlay` | `15` | 统一右下角后台任务与缓存告警浮层：空闲自动隐藏，有活跃任务、防抖倒计时、缓存告警或近期失败时浮出，支持最小化胶囊与跳转 `/tasks` |

### 3. 接入统一任务管理器（`QueueService` 与 `admin:cache-notices`）

插件可通过 `queue.register(taskType, handler, meta)` 声明 `pluginId`、`title`、`permission`、`cacheScope` 与 `retryable`，并使用 `queue.startJob` / `queue.scheduleDebouncedJob` 创建批次或防抖合并任务（未显式创建 Job 的普通队列消息也会自动记账并传播 `cacheScopes`）。需要向统一浮层或 `/tasks` 缓存 Tab 上报状态（或支持防抖立即执行）的服务端插件可监听 `admin:cache-notices` 与 `tasks:run-now` 事件。

## 内部参考（导航模型与源码结构）

<details>
<summary>展开站点导航数据模型（<code>site.navigation</code> 与 <code>builtinNavItems</code>）</summary>

- **`GET /v1/admin/settings`**：返回持久化的 `navigation: SiteNavItemConfig[] | null`（`null` 表示沿用 SSR 插件默认注册顺序）以及由宿主动态解析的 `builtinNavItems: BuiltinNavItemDTO[]`（包含所有已启用 SSR 插件注册的内置导航项及其全语言标签）。
- **`PATCH /v1/admin/settings`**：接受 `navigation: SiteNavItemConfig[] | null`（最多 50 项；传 `null` 恢复默认），写入公开键 `site.navigation` 并返回 `X-Rin-Cache-Scope: full` 触发全站缓存失效。服务端校验规则如下：
  - **自定义链接**：必须为站内路径（`/`，拒绝 `//`）或 `https://` / `http://` / `mailto:`，且具备非空显示名称。
  - **图标（`icon`）**：支持内联 `<svg>`（经 `@openrin/markdown/edge` 的 `sanitizeSvg` 净化）或安全的 `/` / `http://` / `https://` 图片地址，最长 `4096` 字符。
  - **仅图标模式（`iconOnly`）**：仅在存在有效图标时生效。
  - **悬停提示（`tooltip`）**：最长 `160` 字符（启用 `iconOnly` 且未填写提示时自动回退为显示名称）。
- **渲染解析**：`@openrin/theme-sdk` 的 `buildThemeNavItems` 在 `site.navigation` 为数组时按配置顺序渲染，自动跳过未启用插件对应的内置项，并将后续新安装或新启用的插件导航项自动追加到末尾。

</details>

<details>
<summary>展开源码目录结构</summary>

```text
packages/plugin-admin-console/
├── package.json
├── rin.plugin.json
└── src/
    ├── admin.ts                          # Admin 插件入口：注册路由、导航与插槽
    └── admin/
        ├── AdminSystemNotices.vue        # shell:notices 待执行迁移提示条
        ├── DashboardPage.vue             # 仪表盘与 dashboard:widgets 宿主
        ├── GeneralSettingsSection.vue    # 常规/多语言/CORS 设置区
        ├── NavigationSettingsSection.vue # 站点导航配置区（site.navigation）
        └── SettingsPage.vue              # 聚合设置页与 settings:sections 宿主
```

</details>
