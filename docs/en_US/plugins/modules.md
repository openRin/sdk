# Modules & Deploy

`@openrin/plugin-modules` (plugin ID: `modules`) powers the **Modules & Plugins** management console in Admin and provides a zero-CLI GitHub App Manifest workflow to install community plugins, sync the `RIN_PLUGINS` repository variable, and trigger Cloudflare Worker redeployments directly from the browser. It pairs seamlessly with `@openrin/server`'s built-in plugin runtime endpoints.

## Purpose & When to Enable

- **When to enable**: Required for apps that expose runtime module toggles, schema-driven plugin configuration, orphaned data purging, or one-click community plugin installation.
- **Lock status**: Declared with `"locked": true` and `"defaultEnabled": true` in `rin.plugin.json`.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `modules` |
| **Package** | `@openrin/plugin-modules` |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts` |
| **Routes (`serverCapabilities.routes`)** | `/v1/admin/plugins` |
| **Injected Services** | `router` |

### Server API Routes

#### 1. GitHub App Deploy Routes Mounted by `@openrin/plugin-modules` (`/api/v1/admin/plugins`)

All routes enforce `requirePermission("site:manage")` and attach `X-Rin-Cache-Scope: none` on mutations:

| Method & Path | Description |
| :--- | :--- |
| `POST /api/v1/admin/plugins/github-app/manifest` | Generates a GitHub App Manifest form payload + 10-min anti-CSRF cookie (`rin_gh_app_state`), supporting personal accounts or organizations (`org`) |
| `GET /api/v1/admin/plugins/github-app/callback` | Exchanges the manifest `code` for App ID, slug, and private PEM key, saves to `site_settings`, and redirects to `/admin/modules?tab=deploy&gh_app=created` |
| `GET /api/v1/admin/plugins/github-app/install-callback` | Binds the `installation_id`, auto-discovers repo/branch/deploy workflow, and redirects to `/admin/modules?tab=deploy&gh_app=installed` |
| `POST /api/v1/admin/plugins/github-app/sync-installations` | Re-syncs installations and reads the repository's `RIN_PLUGINS` variable |
| `DELETE /api/v1/admin/plugins/github-app` | Disconnects the GitHub App and clears stored deploy config |
| `GET /api/v1/admin/plugins/status` | Returns deploy status and `RIN_PLUGINS`; pass `?refresh=1` (and optional `repo=...`) to also list available repos, branches, workflows, and latest workflow run |
| `PATCH /api/v1/admin/plugins/target` | Updates target `repoFullName`, `defaultBranch`, and `workflowFile` |
| `PUT /api/v1/admin/plugins/repos` | Validates and normalizes community plugin specs, writes the GitHub Actions variable `RIN_PLUGINS`, and sets `pendingDeploy: true` |
| `POST /api/v1/admin/plugins/deploy` | Triggers `workflow_dispatch` on the configured workflow and branch |
| `GET /api/v1/admin/plugins/deploy-status` | Polls the latest GitHub Actions run status and link |
| `GET /api/v1/admin/plugins/release-channels` | Returns current build info, configured `RIN_VERSION`, and npm dist-tags across the 4 npm channels (`release`, `rc`, `alpha`, `nightly`); source-only `dev` is resolved without npm dist-tags; pass `?refresh=1` to bypass the 5-minute cache |
| `PUT /api/v1/admin/plugins/version` | Validates a channel (`release`, `rc`, `alpha`, `nightly`, `dev`) or pinned semver version, writes `RIN_VERSION`, and optionally triggers a deployment (`deploy: true`) |

> **GitHub App callback URLs**: During one-click creation, the GitHub App Manifest automatically populates both callback URLs from your current Admin origin. If you move to a new custom domain later, update these URLs in your GitHub App settings:
> - **Manifest Redirect URL**: `https://blog.example.com/api/v1/admin/plugins/github-app/callback`
> - **Installation Setup URL**: `https://blog.example.com/api/v1/admin/plugins/github-app/install-callback`

> **Release channels**: npm packages are published across 4 channels (`release`, `rc`, `alpha`, `nightly`). Bleeding-edge `dev` builds directly from `main` source (never published to npm) and requires confirming an instability & data-safety warning in Admin before switching.

#### 2. Companion Runtime Routes in `@openrin/server`

`ModulesPage.vue` also calls these core host routes:

- `GET /api/v1/admin/plugins/runtime`: returns runtime snapshots of bundled plugins and themes (state, services, `ownedTables`, pending migrations, `configSchema`, masked `config`) plus `orphans`.
- `PATCH /api/v1/admin/modules`: toggles module states (`403 settings.moduleLocked` for locked plugins) and applies newly enabled plugin migrations.
- `PUT /api/v1/admin/plugins/:id/config`: validates and persists plugin configuration against `configSchema` (preserving blank secrets), bumps `cacheEpoch`, and reconciles.
- `GET /api/v1/admin/plugins/:id/purge-preview` / `DELETE /api/v1/admin/plugins/:id/data`: inspects and purges disabled/orphaned plugin storage (runs `onUninstall`, drops `ownedTables`, deletes `plugin_kv`, clears `plugins.configs` and migration rows).

## Database Tables & Migrations

No dedicated tables. Persists configuration in kernel `site_settings`:

- `SETTING_KEYS.PLUGIN_DEPLOY_CONFIG` (`plugins.github_app`, private): GitHub App credentials, installation binding, and last deploy run;
- `SETTING_KEYS.MODULES_STATES` (`modules.states`, public): module enable/disable overrides;
- `SETTING_KEYS.PLUGIN_CONFIGS` (`plugins.configs`, private): per-plugin config JSON map.

## Admin UI, Routes & Navigation

- **Routes & Nav**: Registers `/modules` (`name: "modules"`, `adminOnly: true`, nav section `system`, `order: 10`) with a unified 3-tab switcher (`?tab=builtin|community|deploy`), plus a backward-compatible `/modules/deploy` alias (`name: "modules-deploy"`) that canonicalizes to `/modules?tab=deploy` while preserving `gh_app` callback query parameters.
- **UI Components**:
  - `ModulesPage.vue` & `ModulePluginRow.vue`: 3-tab workspace (**Built-in Modules**, **Community Plugins**, **Deploy & Updates**) listing installed plugins and themes with status badges, lock indicators, dependency metadata, toggles, and inline tab switching to deploy settings;
  - `PluginConfigDialog.vue`: renders schema-driven forms from each plugin's `configSchema` with secret masking;
  - `PluginPurgeDialog.vue`: displays table row counts, KV counts, and migrations before destructive cleanup;
  - `PluginDeployPanel.vue`, `PluginRepoList.vue`, `GitHubConnectionCard.vue` & `plugin-deploy/*`: embedded **Deploy & Updates** tab panel with default-collapsed release channel & connection settings, guided onboarding (`PluginSetupStepper.vue`), community plugin repo list (`RIN_PLUGINS`), and one-click GitHub Actions redeployment;
  - `ReleaseChannelSection.vue`, `DevChannelWarningDialog.vue` & `use-release-channel.ts`: single-row summary header (collapsed by default) showing the running version, active channel, and update/source badge; expands to configure the 4 npm channels (`release`, `rc`, `alpha`, `nightly`), the source-only `dev` channel (gated behind a risk & D1 backup warning dialog), or pin exact semver versions and save/deploy `RIN_VERSION`.

## Extending or Integrating

Declare `configSchema` in your `rin.plugin.json` (and optionally `onUninstall` in `server.ts`) to automatically get Admin configuration dialogs and safe data purge support:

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
  { key: "maxItems", label: "Max Items", type: "number", default: 20, min: 1, max: 100 },
];

export default schema;
```

```ts
// plugins/my-plugin/src/server.ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "my-plugin",
  apply(ctx, config) {
    // config is already validated and defaulted against configSchema
    ctx.logger.info("Loaded config", { maxItems: config.maxItems });
  },
  async onUninstall({ kv }) {
    // Invoked when an admin purges the disabled plugin
    await kv.delete("cached-state");
  },
});
```

## Source Layout

```text
packages/plugin-modules/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                         # Server entrypoint: lazy /v1/admin/plugins deploy routes
    ├── admin.ts                          # Admin entrypoint: /modules & /modules/deploy routes + nav item
    ├── deploy/
    │   ├── plugin-deploy.ts              # Permission & cache-scope wrapper
    │   ├── deploy-manifest-routes.ts     # GitHub App Manifest creation, callbacks & sync
    │   ├── deploy-sync-routes.ts         # status / target / repos / deploy / deploy-status
    │   ├── deploy-version-routes.ts      # release-channels / version (RIN_VERSION) routes
    │   ├── npm-dist-tags.ts              # 4-channel npm dist-tag resolver & 5-min cache
    │   ├── deploy-store.ts               # site_settings(plugins.github_app) store
    │   ├── github-app.ts                 # Re-exports
    │   ├── github-app-auth.ts            # RS256 JWT signing & installation token exchange
    │   ├── github-app-api.ts             # GitHub API calls & RIN_PLUGINS / RIN_VERSION sync
    │   └── github-app-workflows.ts       # Branch/workflow discovery & workflow_dispatch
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
