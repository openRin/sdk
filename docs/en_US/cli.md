# OpenRin CLI Guide

`@openrin/cli` provides the `openrin` binary to manage plugin synchronization, multi-target code generation (including AOT dispatch tables), Admin SPA & Worker builds, local development, and automated Cloudflare Workers deployment.

## Commands

```bash
openrin sync                           # Resolve plugin manifests and generate .rin/generated/*
openrin build                          # sync + build Admin SPA + build Web client assets & Worker
openrin dev                            # build + run wrangler dev (default port 4321)
openrin dev --admin                    # sync + start Admin Vite HMR server (default port 4322, proxies /api)
openrin deploy                         # Build, provision D1/Queue, preserve remote bindings, and deploy Worker
openrin check-i18n [--sdk] [--cwd dir] # Static i18n check (duplicates, parity, missing/unused keys, placeholders)
```

### Build Output Layout

- `.rin/generated/`: generated entrypoints (`worker-entry.ts`, `admin-entry.ts`, `admin-index.html`, `islands-boot.ts`, `server-plugins.ts`, `ssr-plugins.ts`, `admin-plugins.ts`, `islands.ts`, `api-dispatch.ts`, `plugin-assets.json`, `main.less`, `enhancer.ts`).
- `.rin/dist/admin/`: Vue 3 Admin SPA bundle.
- `.rin/dist/web/client/`: public client assets, theme/plugin CSS, islands, embedded `/admin/`, and `_headers`.
- `.rin/dist/web/server/`: code-split ESModule Worker bundle (`index.js`, `chunks/*`) and generated `wrangler.json`.
- `.rin/.wrangler/state/`: local D1/Queue persistence directory used by `openrin dev`.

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
| `bindings` | `readonly HealthBindingKey[]` | — | Additional Cloudflare binding keys (`db`, `r2`, `siteMirror`, `queue`, `images`, `rateLimiter`, `ai`, `analyticsEngine`) merged into `DECLARED_BINDINGS` for `/api/v1/health` |
| `adminTitle` | `string` | `"Rin Admin"` | `<title>` for the embedded Admin SPA HTML |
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
| `RIN_VERSION` | Optional release channel (`release`, `rc`, `alpha`, `nightly`) or pinned semver version embedded into `BUNDLED_BUILD_INFO.releaseChannel` (`dev` on `main` is source-only and not published to npm) |
| `GITHUB_TOKEN` | Optional token used when downloading archives from private GitHub repositories |

### Supported Plugin Spec Formats

| Spec Type | Examples | Resolution |
| :--- | :--- | :--- |
| **Scoped npm package** | `@openrin/plugin-auth` | Resolves `rin.plugin.json` from `node_modules` and emits subpath imports (`/server`, `/admin`, `/ssr`, `/migrations`, `/config-schema`) |
| **Workspace plugin** | `plugins/entries`, `builtin:db-migrator` | Resolves `plugins/<id>` relative to workspace root |
| **Local directory** | `local:../my-plugin`, `file:./vendor/theme` | Copies into `.rin-plugins/plugin-<n>` (skipping `node_modules`, `.git`, `dist`) |
| **GitHub repository** | `owner/repo`, `owner/repo#v1.0.0`, `owner/repo@main`, `owner/repo/subpath#ref`, `https://github.com/owner/repo/tree/main/packages/foo` | Downloads tarball from GitHub and extracts into `.rin-plugins/plugin-<n>` |

> Islands declared by community plugins are automatically namespaced as `${pluginId}:${islandName}` to prevent collisions with built-in plugins.

### Build-Time CSS Import Guard

During `openrin sync` (on plugin/theme `styles` files) and `openrin build` (across `.less` files and `.vue` `<style>` blocks in both Web and Admin builds), `@openrin/cli` enforces a guard against bare `@import` statements targeting `@openrin/ui/styles/(index|tokens|prose|reset|primitives|controls|feedback).less`. Because the host stylesheets (`@openrin/web-host` and `@openrin/admin-app`) already load `@openrin/ui/styles/index.less`, plugins and themes should consume CSS custom properties (`var(--rin-*)`) directly instead of re-importing base stylesheets (or use `@import (reference)` if Less-level references are genuinely needed).

## AOT Dispatch Codegen (`api-dispatch.ts`)

To avoid loading every plugin on cold start, `generateApiDispatchSource` compiles each plugin's `serverCapabilities` into a zero-regex, segment-switched trie and bitmask router in `.rin/generated/api-dispatch.ts`:

- **`resolveRoutePluginIds(path)`**: skips an optional `/api` prefix and walks a static segment `switch` trie to return the exact plugin IDs required for the request (automatically promotes bitmasks to `BigInt` when > 30 server plugins are bundled).
- **`isPublicReadPath(path)`**: compiles `publicReadRoutes` (plus built-in `/v1/health` and `/v1/site`) into a boolean trie for fast anonymous read checks.
- **Transitive Service Closures**: inspects `providesServices` and `requiresServices` to build a dependency graph; matching a consumer's route or event automatically activates all transitive service providers.
- **Capability Service Mapping**:
  - `services` includes `"mcp"` → registers `/mcp` route hit;
  - `"resources"` → registers `/v1/admin/resources`;
  - `"notifier"` → registers `/v1/admin/notifications`;
  - `"cron"` / `"queue"` / `"email"` → added to `API_CRON_PLUGIN_IDS`, `API_QUEUE_PLUGIN_IDS`, `API_EMAIL_PLUGIN_IDS`;
  - `"middleware"` / `"markdown"` or omitted `serverCapabilities` → marked always-active (`API_ALWAYS_ACTIVE_PLUGIN_IDS`).
- **`API_EVENT_SUBSCRIBERS`**: static map of event names to subscriber plugin IDs (`"*"` marks the plugin always-active).
- **`DECLARED_BINDINGS` (`server-plugins.ts`)**: merges `"db"`, `"queue"` (if any plugin uses the `queue` service), plugin `serverCapabilities.bindings`, active bindings in `wrangler.jsonc`/`wrangler.json`, and `rin.config.ts` `bindings` in canonical `HEALTH_BINDING_KEYS` order for `/api/v1/health`.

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

Bindings attached in the Cloudflare Dashboard (such as R2 buckets, KV namespaces, Workers AI, or Email Sending) are often absent from `wrangler.jsonc`. When `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set, `openrin deploy` fetches the deployed Worker's current bindings and merges any missing ones into `.rin/dist/web/server/wrangler.json` via `mergeRemoteBindingsIntoWranglerConfig` (never overwriting bindings declared locally). Supported binding types:

`r2_bucket`, `kv_namespace`, `d1`, `queue`, `service`, `ai`, `browser`, `images`, `version_metadata`, `hyperdrive`, `vectorize`, `analytics_engine`, `mtls_certificate`, `send_email`, `durable_object_namespace`, `secrets_store_secret`, and `ratelimit`.

Deployment also passes `--keep-vars` to preserve Dashboard environment variables and secrets.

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

## Static i18n Analysis (`openrin check-i18n`)

`openrin check-i18n` runs a zero-dependency static analyzer across TypeScript, TSX, and Vue SFC files to catch i18n bugs before runtime:

```bash
openrin check-i18n              # Auto-detect SDK vs app mode in current workspace
openrin check-i18n --sdk        # Force SDK monorepo mode
openrin check-i18n --cwd ./app  # Check a specific workspace directory
openrin check-i18n --json       # Output machine-readable JSON report
```

### Checks Performed

1. **Duplicated & Shadowed Keys**:
   - In-file duplicate object properties inside dictionary files, error maps, and `admin.addMessages(...)` literals (with exact file and line numbers).
   - Cross-file collisions within the same locale (e.g. two split files under `dictionaries/en/` defining the same flattened key).
   - Cross-layer shadowing (e.g. a plugin's `admin.addMessages(...)` redefining a key already owned by `@openrin/i18n`, `@openrin/admin-runtime`, or an app dictionary layer).
2. **Locale Parity & Missing Call-Site Keys**:
   - Verifies every configured locale (`en`, `zh-CN`, `zh-TW`, `ja` by default) defines the exact same set of non-empty keys per owned layer.
   - Verifies every static `t("...")`, `*.t("...")`, `*Key: "..."` (`labelKey`, `titleKey`, `descKey`, `descriptionKey`, `placeholderKey`, `emptyKey`, `subtitleKey`, `confirmKey`, `errorKey`), `new AppError(..., "...")` (excluding `AppError.raw`), `validateJson`, `validationErrorResponse`, `localizedErrorPayload`, and `translateServerError` call resolves to a defined UI or server error key.
3. **Unused Keys**:
   - Flags any key defined in workspace-owned dictionaries or plugin `admin.addMessages(...)` that is never referenced in non-test source files, unless matched by an explicit `dynamicPatterns` regex or listed in `exportedKeys` / `allowUnusedKeys`.
4. **Placeholder Parity**:
   - Extracts `{{name}}` and `{name}` interpolation placeholders for every key and verifies all locales match the baseline (`en`) placeholder set.
5. **Plugin Manifest i18n (`manifest-i18n`)**:
   - Scans `rin.plugin.json` across workspace root, `packages/*`, and `plugins/*`, requiring every non-base locale (`zh-CN`, `zh-TW`, `ja`) to provide a non-empty `name` (and non-empty `description` whenever top-level `description` is set).
6. **Declarative Schema i18n (`schema-i18n`)**:
   - Audits `ThemeSettingsSchema`, `ThemeMetadata`, `PluginConfigSchema`, `AdminResourceSpec` (`resources.register(...)` / `defineAdminResource(...)`), `NotificationEventDefinition` (`registerEvent(...)`), and `NotificationProviderDefinition` (`registerProvider(...)`) for complete non-base locale translations across field labels, descriptions, prose placeholders, select options, resource columns/filters/actions, and all 4 locales in notification `defaultTemplates`.

### Configuration (`i18n-check.config.json` or `rin.config.ts`)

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
