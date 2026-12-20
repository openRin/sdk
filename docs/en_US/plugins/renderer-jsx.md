# JSX SSR Renderer

`@openrin/plugin-renderer-jsx` (plugin ID: `renderer-jsx`) runs inside the SSR plugin kernel, wrapping `@openrin/jsx`'s synchronous Micro-JSX runtime and the active theme's `theme.Layout` to expose the `renderer` service.


## Screenshots

![SSR site homepage rendered by renderer-jsx](/screenshots/classic-home.webp)

![SSR article reading page rendered by renderer-jsx](/screenshots/article-reading.webp)

## Purpose & When to Enable

- **When to enable**: Required for any OpenRin application that serves server-rendered HTML pages with themes.
- **Lock status**: Declared with `"locked": true` and `"defaultEnabled": true` in `rin.plugin.json`. Ships only an `ssr` entrypoint (zero impact on API Worker or Admin SPA bundles, no DB tables or Admin UI).

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `renderer-jsx` |
| **Package** | `@openrin/plugin-renderer-jsx` |
| **Entrypoint** | `ssr`: `./src/ssr.tsx` |
| **Service Provided (SSR Kernel)** | `renderer` (`RendererJsxService`) |
| **Dependencies** | `@openrin/jsx`, `@openrin/theme-sdk`, `@openrin/plugin-kernel` |

### Service Provided: `RendererJsxService`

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

- **`renderDocument(node)`**: calls `@openrin/jsx`'s `renderHtmlDocument(node)` to synchronously serialize a Micro-JSX tree into a full HTML document with `<!doctype html>` and zero async microtask overhead.
- **`wrapLayout(theme, { site, render, title, bodyHtml })`**: wraps a pre-rendered HTML string (`raw(bodyHtml)`) inside `<theme.Layout>` and renders the full document.

## Extending or Integrating

SSR plugins use `defineSsrPlugin`, inject `ssr` (and optionally `renderer`), and add `/** @jsxImportSource @openrin/jsx */` when authoring JSX.

### Example 1: Render a Page Directly with JSX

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

### Example 2: Wrap Pre-Rendered HTML with `renderer.wrapLayout`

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
<summary>Expand source layout</summary>

```text
packages/plugin-renderer-jsx/
├── package.json
├── rin.plugin.json
└── src/
    └── ssr.tsx     # Provides the synchronous renderer service (RendererJsxService)
```

</details>
