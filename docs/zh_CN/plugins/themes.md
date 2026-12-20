# 主题管理

`@openrin/plugin-themes`（插件 ID：`themes`）提供站点主题切换与外观参数持久化 API，以及管理后台中的 **主题与外观** 配置页和仪表盘当前主题状态卡片。

> [!TIP]
> 编写自定义主题（`RinTheme` 契约、插槽与样式规范）请参阅 [主题开发指南](/plugins/theme-development)。


## 界面预览

![主题外观管理页：预览、切换与外观配置](/screenshots/admin-appearance.webp)

## 用途与启用时机

- **何时启用**：应用打包了一个或多个符合 `@openrin/theme-sdk` 契约的主题（`kind: "theme"`），并需要管理员在后台切换主题或调整外观参数时启用。
- **锁定状态**：可选插件（`"locked": false`，`"defaultEnabled": true`）；纯 API / 无主题站点可不引入。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `themes` |
| **Package** | `@openrin/plugin-themes` |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts` |
| **声明路由（`serverCapabilities.routes`）** | `/v1/admin/theme` |
| **注入依赖（`inject`）** | 必选：`router`；运行时通过 `ctx.service("themes")` 读取 `@openrin/server` 注入的 `readonly ThemeMetadata[]` |
| **配置存储（`site_settings`）** | `theme.active`、`theme.settings.<themeId>`（均为 `isPublic: true`） |

### 服务端 API 路由（`/v1/admin/theme`）

| 方法与路径 | 权限要求 | 说明 |
| :--- | :--- | :--- |
| `PATCH /v1/admin/theme` | `requirePermission("site:manage")` | 使用 `UpdateThemeSchema` 校验 `{ activeThemeId, themeSettings }`，经 `resolveThemeSettings(matched.settingsSchema, input.themeSettings)` 清洗默认值与合法范围后，原子写入 `theme.active` 与 `theme.settings.<themeId>` 并递增 `cacheEpoch`，返回 `{ ok: true, activeThemeId, themeSettings, cacheEpoch }` |

## 后台界面、路由与插槽贡献

| 类型 | ID / 路由名 | 路径 / 插槽 | 权限 / 排序 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| 后台路由 & 导航 | `themes` | `/themes` | `adminOnly: true`，`appearance` / `65` | 展示所有已打包主题卡片（含本地化名称/简介），按选中主题的 `settingsSchema` 动态渲染外观参数表单并调用 `PATCH /v1/admin/theme` 保存 |
| 仪表盘卡片插槽 | `themes:active-widget` | `dashboard:widgets` | `order: 20` | 在仪表盘顶部展示当前激活主题名称、版本与快捷跳转入口 |

## 其他插件或主题如何扩展与集成

主题包只需在 `rin.plugin.json` 中设置 `"kind": "theme"` 并导出 `ThemeMetadata`（包含 `settingsSchema`，默认值字段使用 **`defaultValue`**），`@openrin/cli` 会在构建期将其自动注入 `themes` 服务：

```json
// themes/my-theme/rin.plugin.json
{
  "manifestVersion": 2,
  "id": "my-theme",
  "kind": "theme",
  "name": "My Theme",
  "version": "1.0.0",
  "entry": "./src/index.tsx",
  "meta": "./src/meta.ts",
  "styles": "./src/styles/theme.less"
}
```

```ts
// themes/my-theme/src/meta.ts
import type { ThemeMetadata } from "@openrin/contracts/lite";

export const themeMeta: ThemeMetadata = {
  id: "my-theme",
  name: "My Theme",
  description: "Minimal edge-first theme",
  version: "1.0.0",
  author: "Community",
  settingsSchema: [
    {
      key: "accentColor",
      label: "Accent Color",
      type: "color",
      defaultValue: "#2563eb",
    },
    {
      key: "showSidebar",
      label: "Show Sidebar",
      type: "boolean",
      defaultValue: true,
    },
  ],
};
```

保存后，主题在 SSR 渲染中可直接从 `site.themeSettings` 读取经校验后的参数值（例如 `site.themeSettings.accentColor`）。

<details>
<summary>展开源码目录结构</summary>

```text
packages/plugin-themes/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                  # Server 入口：PATCH /v1/admin/theme
    ├── admin.ts                   # Admin 入口：/themes 路由、导航与仪表盘卡片
    └── admin/
        ├── ActiveThemeWidget.vue  # dashboard:widgets 当前主题摘要卡片
        ├── ThemesPage.vue         # 主题切换与动态参数配置页
        ├── use-themes-page.ts     # 页面状态与保存逻辑
        └── themes.less            # 主题管理页样式
```

</details>
