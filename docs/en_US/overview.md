# SDK & Architecture Overview

`@openrin/*` is an open-source edge application development kit built for Cloudflare Workers and D1. Its 25 lockstep-versioned packages form a strictly downward Directed Acyclic Graph (DAG).

- Boot blogs, status pages, documentation portals, or lightweight SaaS apps with zero `apps/` boilerplate.
- Start from your role below, then expand the full package matrix and extension APIs as needed.

## Zero-`apps/` Application Boot Model

Applications built on OpenRin SDK do not need to maintain `apps/web` or `apps/admin` directories. An application repository only needs:

1. `rin.config.ts`: declares platform plugins, custom domain plugins, locked plugins, and optional lifecycle hooks.
2. `wrangler.jsonc`: defines Worker name, D1 (`DB`), and Queue (`TASK_QUEUE`) bindings.
3. Custom domain plugins (e.g., `plugins/*`) and an optional `worker-hooks.ts`.

```ts
// rin.config.ts — Minimal status page / custom SaaS app example
import { defineRinAppConfig } from "@openrin/cli";

export default defineRinAppConfig({
  adminTitle: "Status Admin",
  workerHooksModule: "./worker-hooks.ts",
  plugins: [
    "@openrin/plugin-admin-console",
    "@openrin/plugin-auth",
    "@openrin/plugin-renderer-jsx",
    "@openrin/plugin-notifications",
    "@openrin/plugin-modules",
    "@openrin/plugin-mcp",
    "plugins/incidents",
    "plugins/monitors",
  ],
  lockedPlugins: ["admin-console", "auth", "renderer-jsx", "modules"],
});
```

When running `openrin sync` or `openrin build`, `@openrin/cli` generates entrypoints in `.rin/generated/`, splits plugins by target runtime, and wires them into the shared runtime hosts:

```mermaid
flowchart LR
  CFG["rin.config.ts + wrangler.jsonc"] --> CLI["@openrin/cli (openrin sync / build)"]
  CLI --> GEN[".rin/generated/*"]
  GEN --> WEB["worker-entry.ts -> @openrin/web-host (createWorkerHandler)"]
  GEN --> ADM["admin-entry.ts -> @openrin/admin-app (mountAdminApp)"]
  GEN --> ISL["islands-boot.ts -> Zero-Vue client islands"]
  GEN --> AOT["api-dispatch.ts -> AOT route/event/service closure tables"]
```

- **`worker-hooks.ts`**: injects custom `siteContextFetcher`, `queryParamCacheRoutes`, and `WorkerLifecycleHooks` (`extraRoutes`, `metaExtraRoutes`, `onApiKernelInit`, `onAfterApiMutation`, `onQueueBatch`) into `@openrin/web-host`.
- **Automatic Kernel Migrations**: if the app root has no `migrations/` folder, `@openrin/cli` automatically points D1 migrations to `node_modules/@openrin/db/migrations` (`0000_kernel.sql`), while plugin-owned `migrations` run dynamically via the migration runner.

## Role Routing

| Your Goal | Recommended Starting Point | Next Step |
| :--- | :--- | :--- |
| **Boot a new app or wire CI/CD** | [OpenRin CLI Guide](./cli.md) | Configure `rin.config.ts`, `openrin deploy`, and env vars |
| **Build a domain plugin or theme** | [Architecture & Manifest](/en/plugins/overview) | Read [Theme Development](/en/plugins/theme-development) and [Best Practices & Pitfalls](/en/plugins/best-practices) |
| **Reuse auth / notifications / MCP / Turnstile** | [Platform Core Plugins](./plugins/index.md) | Jump to the plugin page for copy-paste integration snippets |
| **Inspect package boundaries & DAG rules** | 6-layer summary below | Expand the full 25-package matrix |

## 25 `@openrin/*` Packages & Strict Downward DAG

All packages share an exact pinned version (lockstep release) and only depend strictly downward, preventing circular imports and keeping Cloudflare Worker bundles minimal.

```mermaid
flowchart TD
  L0["Layer 0 · Zero-Dependency Primitives<br/>contracts / db / jsx"]
  L1["Layer 1 · Foundation Capabilities<br/>i18n / markdown / plugin-kernel / ui"]
  L2["Layer 2 · Kernel & Runtime Core<br/>edge-core / core / theme-sdk / admin-runtime"]
  L3["Layer 3 · Admin UI & Empty-Shell Server<br/>admin-ui / server"]
  L4A["Layer 4 · 9 Platform Core Plugins<br/>plugin-admin-console / plugin-auth / plugin-oauth-oidc /<br/>plugin-turnstile / plugin-renderer-jsx / plugin-themes /<br/>plugin-notifications / plugin-modules / plugin-mcp"]
  L4B["Layer 4 · Shared Runtime Hosts<br/>web-host / admin-app"]
  L5["Layer 5 · Sync, Build & Deploy Toolchain<br/>cli"]

  L5 --> L4B
  L4B --> L3
  L4A --> L3
  L3 --> L2
  L2 --> L1
  L1 --> L0
```

| Layer | Packages | Core Focus |
| :--- | :--- | :--- |
| **Layer 0 · Primitives** | 3 | Zero-dependency contracts/validation, D1 helpers, and sync Micro-JSX |
| **Layer 1 · Foundation** | 4 | i18n registries, edge Markdown sanitization, plugin micro-kernel, and Vue/SSR UI |
| **Layer 2 · Runtime Core** | 4 | Cloudflare empty-shell drivers, dynamic RBAC/settings, theme SDK, and Admin runtime |
| **Layer 3 · UI & Server** | 2 | Reusable Admin UI components and empty-shell API/Queue/Cron/Email kernel |
| **Layer 4 · Plugins & Hosts** | 11 | 9 built-in platform core plugins + `web-host` / `admin-app` shared hosts |
| **Layer 5 · Toolchain** | 1 | `@openrin/cli` sync, AOT codegen, build, dev, and deploy pipeline |

<details>
<summary>Expand full 25 <code>@openrin/*</code> package matrix</summary>

| Layer | Package | Responsibility |
| :--- | :--- | :--- |
| **Layer 0** | `@openrin/contracts` | Typed API schemas, micro-validator (`v`), zero-dep edge `Router`, `RinPluginManifestSchema`, and base RBAC roles |
| **Layer 0** | `@openrin/db` | Cloudflare D1 query helpers (`findOne`/`findMany`/`insertRow`/`updateRow`/`deleteRow`), plugin KV isolation, and kernel migrations (`0000_kernel.sql`) |
| **Layer 0** | `@openrin/jsx` | Zero-dependency synchronous Micro-JSX runtime and HTML document renderer (`renderHtmlDocument`) |
| **Layer 1** | `@openrin/i18n` | Lightweight locale dictionaries (`zh-CN`/`zh-TW`/`en`/`ja`), locale routing, and dynamic extension registries (`registerTranslations`, `registerServerErrors`) |
| **Layer 1** | `@openrin/markdown` | Edge-safe Markdown compiler, `HTMLRewriter`-based `sanitizeRenderedHtml`, TOC extractor, and zero-dep syntax highlighter |
| **Layer 1** | `@openrin/plugin-kernel` | Workers-native Cordis-style plugin micro-kernel (Fibers, sync/async DI, EventBus, `PluginReconciler`) |
| **Layer 1** | `@openrin/ui` | App-agnostic Vue 3 primitives (`Rin*`), split Less stylesheets (`tokens.less` vars + `prose.less` typography), and `./ssr` + `./dom` vanilla helpers |
| **Layer 2** | `@openrin/edge-core` | Zero-business-logic Cloudflare Workers micro-kernel (D1/R2 drivers, Static Engine, `<cf-live>`, declarative `resources`) |
| **Layer 2** | `@openrin/core` | Domain-agnostic core utilities: dynamic RBAC (`registerRolePermissions`), `SETTING_KEYS`, shared footer renderer (`renderSiteFooterHtml`), site settings store, and `cacheEpoch` |
| **Layer 2** | `@openrin/theme-sdk` | Theme contract (`RinTheme`, `ThemeContentSlots` including `afterProse`), SSR layout primitives, nav resolver (`buildThemeNavItems` with icon/tooltip support), pagination href builder (`buildPaginationHref`), and theme settings resolver (`resolveThemeSettings`) |
| **Layer 2** | `@openrin/admin-runtime` | Admin SPA runtime kernel, HTTP/SWR cache, `coreApi`, plugin host, and Vue composables |
| **Layer 3** | `@openrin/admin-ui` | Reusable Admin SPA layouts, list/batch toolbars, `PluginSlot`, and schema-driven forms |
| **Layer 3** | `@openrin/server` | Empty-shell Worker API and background runtime kernel (`createApiApp`, D1 sessions, dynamic CORS, auth middleware, Queue/Cron/Email dispatch) |
| **Layer 4** | `@openrin/plugin-admin-console` | Admin dashboard, general site settings, and pending-migration system notices |
| **Layer 4** | `@openrin/plugin-auth` | Session auth (Cookie/JWT), Personal Access Tokens (PAT), user management, initial setup wizard, and session pruning |
| **Layer 4** | `@openrin/plugin-oauth-oidc` | Generic OAuth2 / OIDC multi-provider sign-in (with GitHub/Google/Microsoft/Discord/GitLab presets and legacy auto-migration) |
| **Layer 4** | `@openrin/plugin-turnstile` | Cloudflare Turnstile verification service (`turnstile`) and admin settings section |
| **Layer 4** | `@openrin/plugin-renderer-jsx` | Synchronous Micro-JSX SSR document renderer service (`renderer`) |
| **Layer 4** | `@openrin/plugin-themes` | Theme switching API, appearance editor page, and active theme dashboard widget |
| **Layer 4** | `@openrin/plugin-notifications` | Unified notification hub (Webhook, Resend, Cloudflare Email, and extensible plugin providers) |
| **Layer 4** | `@openrin/plugin-modules` | Module toggling, plugin config UI, orphaned data purging, and GitHub App deployment workflow |
| **Layer 4** | `@openrin/plugin-mcp` | Model Context Protocol JSON-RPC endpoint (`/mcp`) and extensible plugin tool registry |
| **Layer 4** | `@openrin/web-host` | Shared Cloudflare Worker entrypoint (`createWorkerHandler`), SSR host, PoP edge cache, and island boot loader |
| **Layer 4** | `@openrin/admin-app` | Shared Vue 3 Admin SPA shell (`mountAdminApp`) and declarative resource workspace |
| **Layer 5** | `@openrin/cli` | `openrin` CLI for plugin sync, AOT dispatch codegen, Vite builds, local dev, and Cloudflare Workers deployment |

</details>

## Core Extension APIs

Translations, localized server errors, and RBAC permissions are registered dynamically at boot time (for example in `worker-hooks.ts` or inside plugins).

### 1. `registerTranslations` — Extend Locale Dictionaries

Exported from `@openrin/i18n` (and `@openrin/i18n/async`), merges custom translation sections per `SupportedLocale` (`zh-CN`, `zh-TW`, `en`, `ja`):

```ts
import { registerTranslations } from "@openrin/i18n";

registerTranslations("en", {
  incidents: {
    title: "Status & Incidents",
    resolved: "Resolved: {{service}}",
  },
});

registerTranslations("zh-CN", {
  incidents: {
    title: "服务状态与事件",
    resolved: "已恢复：{{service}}",
  },
});
```

> [!TIP]
> Admin plugins can call `admin.addMessages(locale, messages)` for eager messages or `admin.addLocaleLoader(loader)` to lazy-load dictionaries per active locale (deduplicated, awaited before locale switches, and automatically disposed on plugin disable).

### 2. `registerServerErrors` — Register Localized Server Error Keys

Exported from `@openrin/i18n/errors`, binds localized templates (supporting `{{param}}` interpolation with automatic fallback to `en`) to custom error keys thrown via `AppError`:

```ts
import { registerServerErrors } from "@openrin/i18n/errors";
import { AppError } from "@openrin/server/errors";

registerServerErrors("en", {
  "incidents.notFound": "Incident #{{id}} was not found.",
});
registerServerErrors("zh-CN", {
  "incidents.notFound": "未找到编号为 #{{id}} 的事件。",
});

throw new AppError("NOT_FOUND", 404, "incidents.notFound", { params: { id: 42 } });
```

<details>
<summary>Compile-time key augmentation (<code>declare module "@openrin/i18n"</code>)</summary>

Apps and plugins can augment `I18nKeyRegistry` and `ServerErrorKeyRegistry` so `t(...)`, `AppError`, and `translateServerError(...)` strictly type-check custom domain keys at compile time (and use `AssertExactDictionary` / `AssertExactFlatKeys` to enforce locale parity):

```ts
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import type { incidentTranslations } from "./dictionaries/en.ts";
import type { incidentServerErrors } from "./errors/en.ts";

declare module "@openrin/i18n" {
  interface I18nKeyRegistry
    extends Record<FlattenDictionaryKeys<typeof incidentTranslations>, true> {}
  interface ServerErrorKeyRegistry extends Record<keyof typeof incidentServerErrors, true> {}
}
```

Pair this with `openrin check-i18n` in CI to catch missing keys, cross-layer duplicates, unused keys, and placeholder mismatches automatically (see [OpenRin CLI Guide](./cli.md#static-i18n-analysis-openrin-check-i18n)).

</details>

### 3. `registerRolePermissions` — Extend the RBAC Matrix

`@openrin/contracts` ships 3 base roles (`admin`, `author`, `member`) and 4 platform permissions (`site:manage`, `users:manage`, `modules:manage`, `media:upload`). Apps and plugins extend these grants via `registerRolePermissions`, integrating seamlessly with `:own` / `:any` ownership semantics:

```ts
import { registerRolePermissions } from "@openrin/core";

registerRolePermissions({
  admin: ["incidents:write:any", "incidents:delete:any"],
  author: ["incidents:write:own"],
  member: ["incidents:read"],
});
```

When evaluating `hasPermission(role, "incidents:write:own", { isOwner })`, a role holding `incidents:write:any` is automatically permitted; otherwise `:own` and `isOwner` are checked.

### 4. `providesServices`, `bindings` & Cache-Scope Helpers

- **AOT service dependency closures**: route-less service providers declare `serverCapabilities.providesServices` in `rin.plugin.json` while consumers declare `requiresServices`. See [OpenRin CLI Guide](./cli.md#aot-dispatch-codegen-api-dispatchts) for transitive closure and `DECLARED_BINDINGS` compilation details (and [Cloudflare Turnstile](./plugins/turnstile.md) for a worked example).
- **Typed cache-scope & D1-bookmark helpers**: use `@openrin/server/cache-scope` (`cacheScopeMiddleware`, `setCacheScope`, `resourceCacheScope`, `skipD1Bookmark`, `getCacheScope`, `isStaticSyncDeferred`) instead of raw `X-Rin-*` header strings. See [Best Practices & Pitfalls](/en/plugins/best-practices) for full caching and public `POST` guidance.
