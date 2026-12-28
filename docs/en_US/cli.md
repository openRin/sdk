# OpenRin CLI Guide

`@openrin/cli` provides the `openrin` binary to manage plugin synchronization, multi-target code generation (including AOT dispatch tables), Admin SPA & Worker builds, local development, and automated Cloudflare Workers deployment.

## Commands

| Scenario | Command | Output / Behavior |
| :--- | :--- | :--- |
| Sync plugin manifests & entrypoints | `openrin sync` | Validates `rin.plugin.json` and generates `.rin/generated/*` |
| Full Web / Admin / Worker build | `openrin build` | Runs `sync`, then builds Admin SPA and Web client/Worker |
| Local Worker & frontend dev | `openrin dev` | Builds and runs `wrangler dev` (default port `4321`) |
| Local Admin SPA HMR dev | `openrin dev --admin` | Runs `sync` and starts Admin Vite HMR (default port `4322`, proxies `/api`) |
| Deploy to Cloudflare Workers | `openrin deploy` | Builds, provisions D1/Queue, preserves remote bindings, and deploys |
| Static i18n audit | `openrin check-i18n [--sdk] [--cwd dir] [--json]` | Checks duplicates, parity, missing/unused keys, and placeholders |
| Static style & code guardrails | `openrin check-styles` / `openrin check-guards [--cwd dir] [--json]` | Enforces no-left-border CSS rules, input/textarea/select focus rules (`input-focus-outline`, `input-focus-inset-ring`, `input-focus-utility`), and 12 Worker/security/hygiene guardrails |

<details>
<summary>Expand <code>.rin/generated/*</code> and build output layout</summary>

- **`.rin/generated/`**: 12 virtual entrypoints emitted by `openrin sync`:
  `worker-entry.ts`, `admin-entry.ts`, `admin-index.html`, `islands-boot.ts`, `server-plugins.ts`, `ssr-plugins.ts`, `admin-plugins.ts`, `islands.ts`, `api-dispatch.ts`, `plugin-assets.json`, `main.less`, `enhancer.ts`.
- **`.rin/dist/admin/`**: Vue 3 Admin SPA bundle.
- **`.rin/dist/web/client/`**: public client assets, theme/plugin CSS, islands, embedded `/admin/`, and `_headers`.
- **`.rin/dist/web/server/`**: code-split ESModule Worker bundle (`index.js`, `chunks/*`) and generated `wrangler.json`.
- **`.rin/.wrangler/state/`**: local D1/Queue persistence directory used by `openrin dev`.

</details>

## `rin.config.ts` Reference

Create `rin.config.ts` in the workspace root using `defineRinAppConfig`:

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

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `plugins` | `readonly string[]` | `[]` | Default plugin/theme specs (`@scope/pkg`, `plugins/<id>`, `builtin:<id>`, `local:<path>`, or GitHub repos) |
| `lockedPlugins` | `readonly string[]` | `[]` | Plugin IDs forced enabled regardless of database state |
| `bindings` | `readonly HealthBindingKey[]` | — | Additional Cloudflare binding keys (`db`, `r2`, `siteMirror`, `queue`, `images`, `rateLimiter`, `ai`, `analyticsEngine`) merged into `DECLARED_BINDINGS` |
| `adminTitle` | `string` | `"Rin Admin"` | `<title>` for the embedded Admin SPA HTML |
| `admin` | `boolean` | auto-detect | Build and serve the embedded Admin SPA; defaults to `true` only when a bundled plugin declares an `admin` entry. Set `false` to skip Admin SPA generation, omit `/admin/` assets & `_headers`, and return `404` on `/admin/` |
| `extraIslandTriggerSelector` | `string` | — | Additional CSS selector forwarded to `bootIslands` for click-to-hydrate triggers |
| `workerHooksModule` | `string` | — | Relative path to a module exporting `{ hooks?, siteContextFetcher?, queryParamCacheRoutes? }` |
| `postDeployHookModule` | `string` | — | Relative path to a module exporting `prepareConfig(ctx)` and/or `postDeploy(ctx)` |
| `devPort` | `number` | `4321` | Local Worker port for `openrin dev` |
| `adminDevPort` | `number` | `4322` | Local Admin Vite port for `openrin dev --admin` |

## Plugin Resolution & Environment Variables

`openrin sync` merges configured plugins with environment overrides and validates every `rin.plugin.json` (`manifestVersion: 2`) against `RinPluginManifestSchema`.

### Environment Variables

| Variable | Behavior |
| :--- | :--- |
| `RIN_BUILTIN_PLUGINS` | When set, **replaces** `rin.config.ts`'s `plugins` list; comma/newline separated IDs (mapped to `plugins/<id>`) or full specs |
| `RIN_PLUGINS` | Appends community or opt-in plugins (`community: true`); comma, semicolon, whitespace, or newline separated (`#` comments ignored) |
| `RIN_FORCE_PLUGINS` | Forces plugin IDs or specs to be locked enabled (unknown specs are added automatically with `forced: true`) |
| `RIN_VERSION` | Optional release channel (`release`, `nightly`; legacy `rc`/`alpha` map to `release`) or pinned semver version embedded into `BUNDLED_BUILD_INFO.releaseChannel` (`dev` on `main` is source-only and not published to npm) |
| `GITHUB_TOKEN` | Optional token used when downloading archives from private GitHub repositories |

### Supported Plugin Spec Formats

| Spec Type | Examples | Resolution |
| :--- | :--- | :--- |
| **Scoped npm package** | `@openrin/plugin-auth` | Resolves `rin.plugin.json` from `node_modules` and emits subpath imports (`/server`, `/admin`, `/ssr`, `/migrations`, `/config-schema`) |
| **Workspace plugin** | `plugins/entries`, `builtin:db-migrator` | Resolves `plugins/<id>` relative to workspace root |
| **Local directory** | `local:../my-plugin`, `file:./vendor/theme` | Copies into `.rin-plugins/plugin-<n>` (skipping `node_modules`, `.git`, `dist`) |
| **GitHub repository** | `owner/repo`, `owner/repo#v1.0.0`, `owner/repo@main`, `owner/repo/subpath#ref`, `https://github.com/owner/repo/tree/main/packages/foo` | Downloads tarball from GitHub and extracts into `.rin-plugins/plugin-<n>` |

> [!NOTE]
> Islands declared by community plugins are automatically namespaced as `${pluginId}:${islandName}` to prevent collisions with built-in plugins.

### Build-Time CSS Import Guard

- **When it runs**: during `openrin sync` (plugin/theme `styles` files) and `openrin build` (all `.less` files and `.vue` `<style>` blocks across Web and Admin builds).
- **What it blocks**: bare `@import "@openrin/ui/styles/(index|tokens|prose|reset|primitives|controls|feedback).less"` statements, which duplicate host stylesheets and cause cascade conflicts.
- **Correct usage**: consume global CSS custom properties (`var(--rin-*)`) directly; if Less-level references are genuinely needed, use `@import (reference)` explicitly.

## AOT Dispatch Codegen (`api-dispatch.ts`)

To avoid loading every plugin on cold start, the CLI compiles each plugin's `serverCapabilities` into a zero-regex, segment-switched trie in `.rin/generated/api-dispatch.ts`:

- **`resolveRoutePluginIds(path)`**: resolves the exact plugin IDs required for a request path.
- **`isPublicReadPath(path)`**: flags anonymous public-read paths (`publicReadRoutes` plus `/v1/health` and `/v1/site`).
- **Transitive service closures**: expands `providesServices` → `requiresServices` at build time so hitting a consumer activates its providers automatically.
- **`DECLARED_BINDINGS` (`server-plugins.ts`)**: merges required Cloudflare binding keys for `/api/v1/health`.

<details>
<summary>Expand AOT bitmask, capability mapping &amp; <code>API_EVENT_SUBSCRIBERS</code> internals</summary>

- **Bitmask promotion**: `resolveRoutePluginIds(path)` skips an optional `/api` prefix and walks a static segment `switch` trie, automatically promoting bitmasks to `BigInt` when > 30 server plugins are bundled.
- **Capability service mapping**:
  - `services` includes `"mcp"` → registers `/mcp` route hit;
  - `"resources"` → registers `/v1/admin/resources`;
  - `"notifier"` → registers `/v1/admin/notifications`;
  - `"cron"` / `"queue"` / `"email"` → added to `API_CRON_PLUGIN_IDS`, `API_QUEUE_PLUGIN_IDS`, `API_EMAIL_PLUGIN_IDS`;
  - `"middleware"` / `"markdown"` or omitted `serverCapabilities` → marked always-active (`API_ALWAYS_ACTIVE_PLUGIN_IDS`).
- **`API_EVENT_SUBSCRIBERS`**: static map of event names to subscriber plugin IDs (`"*"` marks the plugin always-active).
- **`DECLARED_BINDINGS` sources**: merges `"db"`, `"queue"` (if any plugin uses the `queue` service), plugin `serverCapabilities.bindings`, active bindings in `wrangler.jsonc`/`wrangler.json`, and `rin.config.ts` `bindings` in canonical `HEALTH_BINDING_KEYS` order.

</details>

## Automated Cloudflare Deployment (`openrin deploy`)

`openrin deploy` works identically from local terminals, GitHub Actions, and Cloudflare Workers Builds (`WORKERS_CI=1`):

```mermaid
flowchart LR
  BUILD["Build .rin/dist (reused in Workers CI if present)"] --> REMOTE["Fetch existing remote Worker bindings"]
  REMOTE --> D1["Resolve or create D1 (default apac) + enable read replication"]
  D1 --> Q["Resolve or create Queue (max_batch_size: 1)"]
  Q --> MERGE["Merge remote Dashboard bindings + run prepareConfig hook"]
  MERGE --> MIG["wrangler d1 migrations apply DB --remote"]
  MIG --> DEP["wrangler deploy --keep-vars + run postDeploy hook"]
```

### 1. Automatic Cloudflare Dashboard Binding Preservation

When `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set, `openrin deploy` fetches the deployed Worker's current bindings and merges any missing ones into `.rin/dist/web/server/wrangler.json` via `mergeRemoteBindingsIntoWranglerConfig` (never overwriting bindings declared locally). Deployment also passes `--keep-vars` to preserve Dashboard environment variables and secrets.

<details>
<summary>Expand all 17 preserved Cloudflare binding types</summary>

`r2_bucket`, `kv_namespace`, `d1`, `queue`, `service`, `ai`, `browser`, `images`, `version_metadata`, `hyperdrive`, `vectorize`, `analytics_engine`, `mtls_certificate`, `send_email`, `durable_object_namespace`, `secrets_store_secret`, and `ratelimit`.

</details>

### 2. Automatic D1 & Queue Provisioning

- **D1 resolution order**: `DB_ID` env → provisioned `wrangler.jsonc` `database_id` (non-placeholder) → existing remote Worker `DB` binding → existing D1 matching `dbName` → creates via `wrangler d1 create <dbName> --location <loc>`.
- **Default D1 location `"apac"`**: overridable via `D1_LOCATION` or `DB_LOCATION` (`weur`, `eeur`, `apac`, `oc`, `wnam`, `enam`).
- **Global Read Replication**: automatically sends `PATCH` with `read_replication: { mode: "auto" }` when API credentials are available.
- **Cloudflare Queue**: resolves queue name from `QUEUE_NAME` → `wrangler.jsonc` `queues.producers[0].queue` → `${workerName}-tasks`, creates it if missing, and writes `binding: "TASK_QUEUE"` with `max_batch_size: 1`.
- **Workers Builds Graceful Degradation**: when `WORKERS_CI=1` and the build token lacks D1/Queue edit permissions, the CLI logs a warning and skips provisioning/CLI migrations instead of failing the build.

### 3. Deployment Environment Variables

| Variable | Description |
| :--- | :--- |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` | Enables remote binding preservation, D1 read replication, and `postDeployHookModule` API access |
| `WORKER_NAME` / `DB_NAME` / `DB_ID` | Overrides Worker name, D1 name, or D1 UUID from `wrangler.jsonc` |
| `D1_LOCATION` / `DB_LOCATION` | D1 location hint when creating a new database (default `apac`) |
| `QUEUE_NAME` | Overrides the task queue name (default `${workerName}-tasks`) |
| `WORKER_CRONS` | Comma-separated cron expressions written to `triggers.crons` |
| `WORKER_CUSTOM_DOMAINS` | Comma-separated custom domains written to `routes`, with the first domain also set as `vars.SITE_ORIGIN` |
| `ALLOW_PROD_DEPLOY` | Safety guard: must be `"true"` for non-CI overrides targeting protected names (`rin-server` / `rin`) |

## Static Code & Edge Guardrails (`openrin check-guards`)

`openrin check-guards` runs zero-dependency static checks across production source files (`packages`, `plugins`, `src`, and `worker-hooks.ts`) plus `.mjs` checks across `scripts/` and `tests/`:

```bash
openrin check-guards              # Check current workspace
openrin check-guards --cwd ./app  # Check a specific workspace directory
openrin check-guards --json       # Output machine-readable JSON report
```

| Rule | Opt-Out | What It Catches |
| :--- | :--- | :--- |
| `no-wait-until` | Yes | `waitUntil()` calls in production code (use `TASK_QUEUE` instead) |
| `no-node-api-in-worker` | Yes | Static/dynamic imports of Node-only modules (`node:fs`, `node:child_process`, etc.) or `bun:sqlite` in Worker code |
| `no-raw-cache-scope-header` | Yes | Hardcoded `X-Rin-Cache-Scope` / `X-Rin-Cache-Defer-Sync` / `X-Rin-Skip-D1-Bookmark` / `X-Rin-Mirror-Deferred` literals (exempts `cache-scope.ts`) |
| `no-island-inner-html` | Yes | `innerHTML`, `outerHTML`, or `insertAdjacentHTML` inside `island*` / `islands/*` scripts |
| `no-password-name-attr` | No | `name="password"` on JS-hydrated inputs |
| `no-svg-html-sanitizer` | Yes | Passing SVG arguments into `sanitizeRenderedHtml(...)` (use `sanitizeSvg`) |
| `no-empty-catch` | Yes | Unexplained empty `catch {}` blocks that swallow failures silently (document inside `catch { // reason }` or via `allow-guard`) |
| `no-dummy-rate-limit-env` | Yes | Passing `{}` to `*rateLimit*(...)` helpers instead of `c.env` |
| `no-in-memory-rate-limit` | No | In-memory rate-limit/cooldown/throttle `Map`/`Set` or local limiter helpers in Worker runtime code; use Cloudflare `RATE_LIMITER` binding via `checkRateLimit(c.env, ...)` |
| `no-bare-ui-style-import` | No | Bare `@import "@openrin/ui/styles/*.less"` outside host shells |
| `no-tailwind-import` | No | `@import "tailwindcss"` in `.less`, `.css`, or Vue `<style>` blocks |
| `no-mjs-files` | No | Any `*.mjs` file under `packages`, `plugins`, `src`, `scripts`, or `tests` |

For suppressible rules, annotate the same line or the immediately preceding non-empty line with `// allow-guard:<rule>: <non-empty reason>` (or `/* allow-guard:<rule>: <reason> */`).

## Static i18n Analysis (`openrin check-i18n`)

`openrin check-i18n` runs a zero-dependency static analyzer across TypeScript, TSX, and Vue SFC files to catch i18n bugs before runtime:

```bash
openrin check-i18n              # Auto-detect SDK vs app mode in current workspace
openrin check-i18n --sdk        # Force SDK monorepo mode
openrin check-i18n --cwd ./app  # Check a specific workspace directory
openrin check-i18n --json       # Output machine-readable JSON report
```

### 6 Core Checks

| Check | Trigger | How to Fix or Exempt |
| :--- | :--- | :--- |
| **Duplicated & Shadowed Keys** | Duplicate object properties in dictionaries, error maps, or `admin.addMessages(...)`; cross-file collisions within the same locale; cross-layer shadowing across SDK/app/plugin layers | Remove duplicate definitions or namespace plugin keys distinctly |
| **Locale Parity & Missing Keys** | Uneven/empty keys across configured locales (`en`, `zh-CN`, `zh-TW`, `ja`); undefined static `t("...")`, `*.t("...")`, `*Key: "..."` (`labelKey`/`titleKey`/`descKey`/`descriptionKey`/`placeholderKey`/`emptyKey`/`subtitleKey`/`confirmKey`/`errorKey`), `new AppError(..., "...")` (excluding `AppError.raw`), `validateJson`, `validationErrorResponse`, `localizedErrorPayload`, or `translateServerError` calls | Add non-empty entries across all locales; replace dynamic keys with explicit branches or add `dynamicPatterns` |
| **Unused Keys** | Keys defined in workspace dictionaries or plugin `admin.addMessages(...)` never referenced in non-test source files | Remove dead keys, or exempt via `dynamicPatterns`, `exportedKeys`, or `allowUnusedKeys` |
| **Placeholder Parity** | `{{name}}` or `{name}` interpolation sets differ from baseline (`en`) | Align placeholder names and counts across every locale |
| **Plugin Manifest i18n (`manifest-i18n`)** | `rin.plugin.json` in root, `packages/*`, or `plugins/*` misses non-base locale (`zh-CN`, `zh-TW`, `ja`) `name` (or `description` when top-level `description` is set) | Populate non-empty translations under `i18n` in `rin.plugin.json` |
| **Declarative Schema i18n (`schema-i18n`)** | `ThemeSettingsSchema`, `ThemeMetadata`, `PluginConfigSchema`, `AdminResourceSpec` (`resources.register` / `defineAdminResource`), `NotificationEventDefinition` (`registerEvent`), or `NotificationProviderDefinition` (`registerProvider`) misses translations for labels, descriptions, prose placeholders, options, columns/filters/actions, or all 4 locales in `defaultTemplates` | Add complete `i18n` metadata and 4-locale `defaultTemplates` |

<details>
<summary>Expand configuration reference (<code>i18n-check.config.json</code> or <code>rin.config.ts</code>)</summary>

Place an optional `i18n-check.config.json` in the workspace root (or set `i18nCheck` inside `rin.config.ts`):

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

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `mode` | `"sdk" \| "app"` | Auto-detected | `"sdk"` when `packages/i18n/src/dictionaries` exists; `"app"` otherwise |
| `locales` | `readonly string[]` | `["en", "zh-CN", "zh-TW", "ja"]` | Locales checked for key and placeholder parity |
| `dynamicPatterns` | `readonly string[]` | `[]` | Explicit regex strings for legitimate dynamic prefix lookups |
| `exportedKeys` | `readonly string[]` | `[]` | Keys exported for downstream apps (exempt from unused-key checks) |
| `allowUnusedKeys` | `readonly string[]` | `[]` | Explicit list of keys exempt from unused-key checks |
| `extraDictionaryPaths` | `readonly string[]` | `[]` | Additional dictionary directories or locale-map files to analyze |
| `scanDirs` | `readonly string[]` | Existing `packages`, `plugins`, `src`, `apps` | Directories scanned for source call sites and inline registrations |

</details>
