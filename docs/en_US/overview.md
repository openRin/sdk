# SDK & Architecture Overview

`@openrin/*` is an open-source edge application development kit built for Cloudflare Workers and D1. Its 25 lockstep-versioned packages form a strictly downward Directed Acyclic Graph (DAG). Beyond powering the [Rin blogging platform](https://github.com/openRin/Rin), it lets developers boot status pages, documentation portals, internal tools, or custom SaaS applications with zero `apps/` boilerplate.

- CLI & build pipeline: [OpenRin CLI Guide](./cli.md)
- Built-in platform plugins: [Platform Core Plugins](./plugins/index.md)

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

## Zero-`apps/` Application Boot Model

Applications built on OpenRin SDK (a blog, status page, or custom SaaS) do not need to maintain `apps/web` or `apps/admin` directories. An application repository only needs:

1. `rin.config.ts`: declares platform plugins, custom domain plugins, locked plugins, and optional lifecycle hooks.
2. `wrangler.jsonc`: defines Worker name, D1 (`DB`), and Queue (`TASK_QUEUE`) bindings.
3. Custom domain plugins (e.g., `plugins/*`) and an optional `worker-hooks.ts`.

When running `openrin sync` or `openrin build`, `@openrin/cli` generates entrypoints in `.rin/generated/`, splits plugins by target runtime, and wires them into `@openrin/web-host` and `@openrin/admin-app`:

```ts
// rin.config.ts — Example: minimal status page / custom SaaS app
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

### Runtime Host Assembly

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

## Core Extension APIs

To keep the SDK domain-agnostic, translations, localized server errors, and RBAC permissions are registered dynamically at boot time (for example in `worker-hooks.ts` or inside plugins).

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

> Admin plugins can call `admin.addMessages(locale, messages)` for eager messages or `admin.addLocaleLoader(loader)` to lazy-load dictionaries per active locale (deduplicated, awaited before locale switches, and automatically disposed on plugin disable).

### 2. `registerServerErrors` — Register Localized Server Error Keys

Exported from `@openrin/i18n` (and `@openrin/i18n/errors`), binds localized templates (supporting `{{param}}` interpolation with automatic fallback to `en`) to custom error keys thrown via `AppError`:

```ts
import { registerServerErrors } from "@openrin/i18n/errors";
import { AppError } from "@openrin/server/errors";

registerServerErrors("en", {
  "incidents.notFound": "Incident #{{id}} was not found.",
});
registerServerErrors("zh-CN", {
  "incidents.notFound": "未找到编号为 #{{id}} 的事件。",
});

// Inside a route handler:
throw new AppError("NOT_FOUND", 404, "incidents.notFound", { params: { id: 42 } });
```

#### Type-Safe Key Augmentation (`declare module "@openrin/i18n"`)

Apps and plugins can augment `I18nKeyRegistry` and `ServerErrorKeyRegistry` via TypeScript module augmentation so `t(...)`, `AppError`, and `translateServerError(...)` strictly type-check custom domain keys at compile time (and use `AssertExactDictionary` / `AssertExactFlatKeys` to enforce locale parity in types):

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

### 3. `registerRolePermissions` — Extend the RBAC Matrix

`@openrin/contracts` ships 3 base roles (`admin`, `author`, `member`) and 4 platform permissions (`site:manage`, `users:manage`, `modules:manage`, `media:upload`). Apps and plugins extend these grants via `@openrin/core`'s `registerRolePermissions`, integrating seamlessly with `requirePermission(...)` and `:own` / `:any` ownership semantics:

```ts
import { registerRolePermissions } from "@openrin/core";

registerRolePermissions({
  admin: ["incidents:write:any", "incidents:delete:any"],
  author: ["incidents:write:own"],
  member: ["incidents:read"],
});
```

When evaluating `hasPermission(role, "incidents:write:own", { isOwner })`, a role holding `incidents:write:any` is automatically permitted; otherwise `:own` and `isOwner` are checked.

### 4. `providesServices` & `requiresServices` — AOT Service Dependency Closures

To minimize cold-start cost on Cloudflare Workers, `@openrin/cli` compiles every plugin's `serverCapabilities` from `rin.plugin.json` into an AOT dispatch table (`.rin/generated/api-dispatch.ts`).

When Plugin A provides a service (such as `turnstile`) without owning HTTP routes of its own, and Plugin B consumes that service on its routes, declaring `providesServices` and `requiresServices` allows the CLI to compute the **transitive dependency closure** at build time so Plugin A activates automatically whenever Plugin B is triggered:

```json
// Service provider (e.g. @openrin/plugin-turnstile/rin.plugin.json)
{
  "serverCapabilities": {
    "routes": [],
    "events": ["admin:settings-sections"],
    "providesServices": ["turnstile"]
  }
}
```

```json
// Service consumer (e.g. plugins/feedback/rin.plugin.json)
{
  "serverCapabilities": {
    "routes": ["/v1/feedback"],
    "requiresServices": ["turnstile"]
  }
}
```

At runtime, the consumer reads `ctx.service("turnstile")` or uses `ctx.inject(["turnstile"], ...)` knowing the provider has already been reconciled for that request.

Plugins can also declare `serverCapabilities.bindings` (a list of `HealthBindingKey` values such as `"r2"`, `"queue"`, `"ai"`, `"analyticsEngine"`) — and apps can add overrides via `rin.config.ts` `bindings` — so `@openrin/cli` emits `DECLARED_BINDINGS` into `.rin/generated/server-plugins.ts` and `/api/v1/health` reports exactly which Cloudflare bindings the application uses.

### 5. Typed Cache-Scope & D1-Bookmark Helpers (`@openrin/server/cache-scope`)

Server routes and plugins should use the typed helpers from `@openrin/server/cache-scope` instead of hardcoding internal `X-Rin-*` header strings:

```ts
import {
  cacheScopeMiddleware,
  resourceCacheScope,
  setCacheScope,
  skipD1Bookmark,
} from "@openrin/server/cache-scope";

app.use("/telemetry/*", cacheScopeMiddleware("none"));

app.post("/entries/:id/publish", async (c) => {
  setCacheScope(c, resourceCacheScope("entry", id), { deferStaticSync: true });
  return c.json({ ok: true });
});

app.post("/beacon", async (c) => {
  setCacheScope(c, "none");
  skipD1Bookmark(c);
  return c.json({ ok: true });
});
```

Consumers (such as `@openrin/web-host` and `worker-hooks.ts`) read these signals via `getCacheScope(headers)` and `isStaticSyncDeferred(headers)`.
