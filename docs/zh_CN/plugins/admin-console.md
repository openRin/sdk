# Admin Console

`@openrin/plugin-admin-console`（插件 ID：`admin-console`）是管理后台 SPA 的基础控制台插件，负责注册首页仪表盘、站点常规设置页以及顶栏待执行数据库迁移提醒，并向所有其他插件开放 `dashboard:widgets` 与 `settings:sections` 扩展插槽。

## 用途与启用时机

- **何时启用**：任何使用 `@openrin/admin-app` 管理后台的应用都应包含此插件。
- **锁定状态**：在 `rin.plugin.json` 中标记为 `"locked": true`、`"defaultEnabled": true`，仅包含前端 `admin` 入口，不包含服务端代码。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `admin-console` |
| **Package** | `@openrin/plugin-admin-console` |
| **目标入口** | `admin`: `./src/admin.ts`（无 `server` / `ssr` / `migrations`） |
| **注入依赖** | `inject: ["admin"]`（`@openrin/plugin-kernel/admin` 的 `AdminRegistryService`） |
| **消费的后端接口** | 由 `@openrin/server` 核心提供：`GET /v1/health`、`GET /v1/site`、`GET/PATCH /v1/admin/settings`、`GET /v1/admin/migrations`、`POST /v1/admin/migrations/apply` |

## 数据库表与迁移

无自有数据库表或迁移。常规站点配置保存在内核表 `site_settings` 中（由 `@openrin/server` 管理）。

## 后台界面、路由与插槽贡献

### 路由与侧边栏导航

| 路由名 | 路径 | 导航分组 / 排序 | 权限要求 | 页面职责 |
| :--- | :--- | :--- | :--- | :--- |
| `dashboard` | `/`（`path: ""`） | `overview` / `1` | 登录用户 | 展示系统健康状态（版本号、`RENDER_VERSION`）、Cloudflare 绑定状态（D1、R2、Site Mirror、Queue、Images、Rate Limiter、Workers AI、Analytics Engine）、已启用模块徽章，以及 `dashboard:widgets` 管理员卡片插槽 |
| `settings` | `/settings` | `system` / `40` | `adminOnly: true` | 托管聚合站点设置表单（`SettingsPage.vue`），通过 `PluginSlot("settings:sections")` 渲染所有配置区，并通过底部浮动条（`AdminFloatingBar`）提供未保存变更重置与保存；保存成功后派发浏览器事件 `window.dispatchEvent(new CustomEvent("rin:settings-saved"))` |

### 贡献的插槽组件

| 目标插槽 | 注册 ID | 排序 | 组件 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `settings:sections` | `general-settings` | `1` | `GeneralSettingsSection.vue` | 站点名称、简介、图标（存在 `media` 模块时支持裁剪上传与复用管理员头像）、默认/启用语言、站点时区（`i18n.timezone`，留空自动跟随默认语言）及可折叠高级 CORS 源配置 |
| `settings:sections` | `navigation-settings` | `2` | `NavigationSettingsSection.vue` | 显式站点导航配置（持久化至 `site.navigation`）：基于后端 `builtinNavItems` 对插件注册的内置导航项排序、显隐与多语言改名，支持为内置与自定义链接配置内联 SVG/图片图标、桌面端仅图标与悬停提示，添加自定义站内/外链并支持重置为默认顺序 |
| `shell:notices` | `system-notices` | `10` | `AdminSystemNotices.vue` | 当管理员登录且检测到未执行的 D1 迁移（`migrationState.pending.length > 0`）时，在顶部展示警告条与一键执行按钮 |

### 向外开放的插槽

- **`dashboard:widgets`**：仅对 `sessionState.user?.role === "admin"` 渲染。
- **`settings:sections`**：传入 `:slot-props="{ form }"`（`SettingsFormState`），供插件在统一保存流程中读写自己的设置字段。

### 站点导航数据模型（`site.navigation` 与 `builtinNavItems`）

- **`GET /v1/admin/settings`** 返回当前持久化的 `navigation: SiteNavItemConfig[] | null`（`null` 表示沿用 SSR 插件默认注册顺序）以及由宿主动态解析的 `builtinNavItems: BuiltinNavItemDTO[]`（包含所有已启用 SSR 插件注册的内置导航项及其全语言标签）。
- **`PATCH /v1/admin/settings`** 接受 `navigation: SiteNavItemConfig[] | null`（最多 50 项；传 `null` 恢复默认）：写入公开配置键 `site.navigation` 并返回 `X-Rin-Cache-Scope: full` 以触发全站缓存失效。服务端会校验自定义链接必须为站内路径（`/`，拒绝 `//`）或 `https://` / `http://` / `mailto:`，且具备非空显示名称；内置与自定义导航项均支持配置 `icon`（内联 `<svg>` 经 `sanitizeRenderedHtml` 净化或安全的 `/`/`http://`/`https://` 图片地址，最长 4096 字符）、`iconOnly`（仅在存在有效图标时生效）以及 `tooltip`（最长 160 字符）。
- **渲染解析**：`@openrin/theme-sdk` 的 `buildThemeNavItems` 在 `site.navigation` 为数组时按配置顺序渲染，自动跳过未启用插件对应的内置项，解析 `iconSvg` / `iconUrl` / `iconOnly` / `tooltip`（启用 `iconOnly` 且未填写提示时自动回退为显示名称），并将后续新安装或新启用的插件导航项自动追加到末尾。

## 其他插件如何扩展或集成

### 1. 向仪表盘添加管理员卡片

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

### 2. 向站点设置页挂载配置区

前端在 `admin.ts` 注册 `settings:sections` 插槽（接收 `props.form: SettingsFormState`），服务端在 `server.ts` 监听 `admin:settings-sections` 瀑布事件以完成读写与密钥保留：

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

export default defineServerPlugin({
  id: "my-feature",
  apply(ctx) {
    ctx.on("admin:settings-sections", (sections) => [
      ...sections,
      {
        id: "myFeature",
        read({ byKey }) {
          return { enabled: byKey.get("my_feature.enabled") === "true" };
        },
        write({ input, updates }) {
          updates.push({
            key: "my_feature.enabled",
            value: Boolean(input.enabled),
            isPublic: false,
          });
        },
      },
    ]);
  },
});
```

## 源码目录结构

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
