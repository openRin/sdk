# Modules & Deploy

`@openrin/plugin-modules` (plugin ID: `modules`, locked enabled) powers the 3-tab **Modules & Plugins** console in Admin for toggling modules, schema-driven plugin configuration, orphan data purging, and zero-CLI GitHub App deployments.


## Screenshots

![Modules console showing built-in toggles and installed plugins](/screenshots/admin-modules.webp)

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `modules` |
| **Package** | `@openrin/plugin-modules` |
| **Lock Status** | `"locked": true`, `"defaultEnabled": true` |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts` |
| **Routes / Injects** | `/v1/admin/plugins`; `inject: ["router"]` |
| **Storage (`site_settings`)** | `plugins.github_app` (private), `modules.states` (public), `plugins.configs` (private) |

## Extending Plugins with Config Dialogs & Safe Purge

Declare `configSchema` in `rin.plugin.json` (and optionally `onUninstall` in `server.ts`) to automatically get Admin configuration dialogs and safe data purge support:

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
  { key: "maxItems", label: "Max Items", type: "number", defaultValue: 20, min: 1, max: 100 },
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

## Admin Console Features (`/modules`)

Registered under nav section `system` (`order: 10`, `adminOnly: true`), with a backward-compatible `/modules/deploy` alias that canonicalizes to `/modules?tab=deploy` while preserving `gh_app` callback query parameters:

- **3-Tab Workspace**: switch smoothly between **Built-in Modules**, **Community Plugins**, and **Deploy & Updates** (`?tab=builtin|community|deploy`), viewing status, lock badges, dependencies, and toggles.
- **Schema Config Dialog**: auto-renders forms from each plugin's `configSchema`, masking secrets and preserving blank fields on save.
- **Safe Data Purge**: previews affected table row counts, KV keys, and migrations before invoking `onUninstall` and deleting orphaned storage.
- **GitHub App Deployment & Plugin Repos**: guided zero-CLI onboarding, community repo list (`RIN_PLUGINS`), and one-click redeployments, with connection settings collapsed by default.
- **Release Channels & Version Pinning**: collapsed single-row summary header expanding to configure the 2 primary npm channels (`release`, `nightly`; legacy `rc` and `alpha` normalize to `release` and stay monotonically synced on npm), source-only `dev` (gated by a risk & D1 backup dialog), or exact semver pins saved to `RIN_VERSION`.

> [!NOTE]
> **GitHub App callback URLs**: auto-filled from your current Admin origin during one-click creation; update them in your GitHub App settings if you later move to a custom domain:
> - **Manifest Redirect URL**: `https://blog.example.com/api/v1/admin/plugins/github-app/callback`
> - **Installation Setup URL**: `https://blog.example.com/api/v1/admin/plugins/github-app/install-callback`

## Reference: Internal API Routes & Source Layout

<details>
<summary>Expand 12 GitHub App deploy routes &amp; 4 companion runtime routes</summary>

#### 1. GitHub App Deploy Routes Mounted by `@openrin/plugin-modules` (`/api/v1/admin/plugins`)

All routes enforce `requirePermission("site:manage")` and attach `X-Rin-Cache-Scope: none` on mutations:

| Method & Path | Description |
| :--- | :--- |
| `POST /api/v1/admin/plugins/github-app/manifest` | Generates a GitHub App Manifest payload + 10-min anti-CSRF cookie (`rin_gh_app_state`), supporting personal accounts or organizations (`org`) |
| `GET /api/v1/admin/plugins/github-app/callback` | Exchanges the manifest `code` for App ID, slug, and private PEM key, saves to `site_settings`, and redirects to `/admin/modules?tab=deploy&gh_app=created` |
| `GET /api/v1/admin/plugins/github-app/install-callback` | Binds `installation_id`, auto-discovers repo/branch/workflow, and redirects to `/admin/modules?tab=deploy&gh_app=installed` |
| `POST /api/v1/admin/plugins/github-app/sync-installations` | Re-syncs installations and reads the repository's `RIN_PLUGINS` variable |
| `DELETE /api/v1/admin/plugins/github-app` | Disconnects the GitHub App and clears stored deploy config |
| `GET /api/v1/admin/plugins/status` | Returns deploy status and `RIN_PLUGINS`; pass `?refresh=1` (and optional `repo=...`) to list repos, branches, workflows, and latest run |
| `PATCH /api/v1/admin/plugins/target` | Updates target `repoFullName`, `defaultBranch`, and `workflowFile` |
| `PUT /api/v1/admin/plugins/repos` | Validates and normalizes community plugin specs, writes `RIN_PLUGINS`, and sets `pendingDeploy: true` |
| `POST /api/v1/admin/plugins/deploy` | Triggers `workflow_dispatch` on the configured workflow and branch |
| `GET /api/v1/admin/plugins/deploy-status` | Polls the latest GitHub Actions run status and link |
| `GET /api/v1/admin/plugins/release-channels` | Returns current build info, `RIN_VERSION`, and npm dist-tags (`release`, `nightly`, plus legacy `rc`/`alpha` aliases); pass `?refresh=1` to bypass the 5-min cache |
| `PUT /api/v1/admin/plugins/version` | Validates a channel (`release`, `nightly`, `dev`; `rc`/`alpha` normalize to `release`) or pinned semver, writes `RIN_VERSION`, and optionally triggers a deployment (`deploy: true`) |

#### 2. Companion Runtime Routes in `@openrin/server`

- `GET /api/v1/admin/plugins/runtime`: returns runtime snapshots of bundled plugins and themes plus `orphans`.
- `PATCH /api/v1/admin/modules`: toggles module states (`403 settings.moduleLocked` for locked plugins) and applies newly enabled plugin migrations.
- `PUT /api/v1/admin/plugins/:id/config`: validates and persists config against `configSchema` (preserving blank secrets), bumps `cacheEpoch`, and reconciles.
- `GET /api/v1/admin/plugins/:id/purge-preview` / `DELETE /api/v1/admin/plugins/:id/data`: inspects and purges disabled/orphaned plugin storage (runs `onUninstall`, drops `ownedTables`, deletes `plugin_kv`, clears `plugins.configs` and migration rows).

</details>

<details>
<summary>Expand source layout</summary>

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
    │   ├── npm-dist-tags.ts              # npm dist-tag resolver & 5-min cache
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

</details>
