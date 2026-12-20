# JSX 服务端渲染

`@openrin/plugin-renderer-jsx`（插件 ID：`renderer-jsx`）是运行在 SSR 内核中的核心渲染插件，封装 `@openrin/jsx` 的同步 Micro-JSX 运行时与当前激活主题的 `theme.Layout`，向 SSR 插件内核提供统一的 `renderer` 服务。


## 界面预览

![JSX 服务端渲染生成的站点首页](/screenshots/classic-home.webp)

![JSX 服务端渲染生成的文章详情页](/screenshots/article-reading.webp)

## 用途与启用时机

- **何时启用**：任何需要向访客输出服务端渲染（SSR）HTML 页面与主题布局的 OpenRin 应用都应启用。
- **锁定状态**：在 `rin.plugin.json` 中标记为 `"locked": true`、`"defaultEnabled": true`，仅包含 `ssr` 目标入口（无 `server` / `admin` 负担，无数据库表或后台界面）。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `renderer-jsx` |
| **Package** | `@openrin/plugin-renderer-jsx` |
| **目标入口** | `ssr`: `./src/ssr.tsx` |
| **提供服务（SSR 内核）** | `renderer`（`RendererJsxService`） |
| **依赖包** | `@openrin/jsx`、`@openrin/theme-sdk`、`@openrin/plugin-kernel` |

### 提供的服务接口：`RendererJsxService`

```ts
export interface RendererJsxService {
  renderDocument(node: SsrNode): string;
  wrapLayout(
    theme: RinTheme,
    options: {
      site: ThemeSiteViewModel;
      render: ThemeRenderContext;
      title?: string;
      bodyHtml: string;
    },
  ): string;
}
```

- **`renderDocument(node)`**：调用 `@openrin/jsx` 的 `renderHtmlDocument(node)` 将同步 JSX 节点树序列化为带 `<!doctype html>` 的完整 HTML 文档，零异步微任务开销。
- **`wrapLayout(theme, { site, render, title, bodyHtml })`**：使用当前激活主题的 `<theme.Layout>` 包裹已有 HTML 字符串（`raw(bodyHtml)`）并渲染为完整 HTML 文档。

## 其他插件如何扩展或集成

SSR 插件通过 `defineSsrPlugin` 注入 `ssr` 服务（并可选消费 `renderer` 服务），文件顶部添加 `/** @jsxImportSource @openrin/jsx */` 即可编写同步 JSX 页面。

### 示例 1：直接用 JSX 渲染页面

```tsx
/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeRenderContext, ThemeSiteViewModel } from "@openrin/theme-sdk";

export default defineSsrPlugin({
  id: "status-pages",
  inject: { required: ["ssr"] },
  apply(ctx) {
    ctx.onDispose(
      ctx.require("ssr").addPage({
        id: "status-home",
        match: (path) => (path === "/status" ? {} : null),
        load: async () => ({ data: { status: "operational" } }),
        render({ data, theme, site, render }) {
          const activeTheme = theme as unknown as RinTheme;
          return (
            <activeTheme.Layout
              site={site as unknown as ThemeSiteViewModel}
              render={render as unknown as ThemeRenderContext}
              title="System Status"
            >
              <main>
                <h1>Service Status: {data.status}</h1>
              </main>
            </activeTheme.Layout>
          );
        },
      }),
    );
  },
});
```

### 示例 2：用 `renderer.wrapLayout` 包裹预渲染 HTML

```tsx
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { RendererJsxService } from "@openrin/plugin-renderer-jsx/ssr";
import type { RinTheme, ThemeRenderContext, ThemeSiteViewModel } from "@openrin/theme-sdk";

export default defineSsrPlugin({
  id: "legacy-html-page",
  inject: { required: ["ssr"], optional: ["renderer"] },
  apply(ctx) {
    ctx.onDispose(
      ctx.require("ssr").addPage({
        id: "legacy-html",
        match: (path) => (path === "/legacy" ? {} : null),
        load: async () => ({ data: { html: "<section><p>Pre-rendered content</p></section>" } }),
        render({ data, theme, site, render }) {
          const renderer = ctx.service("renderer") as RendererJsxService | undefined;
          if (!renderer) return null;
          return renderer.wrapLayout(theme as unknown as RinTheme, {
            site: site as unknown as ThemeSiteViewModel,
            render: render as unknown as ThemeRenderContext,
            title: "Legacy Page",
            bodyHtml: data.html,
          });
        },
      }),
    );
  },
});
```

<details>
<summary>展开源码目录结构</summary>

```text
packages/plugin-renderer-jsx/
├── package.json
├── rin.plugin.json
└── src/
    └── ssr.tsx     # 定义并向 SSR 内核提供 renderer 服务（RendererJsxService）
```

</details>
