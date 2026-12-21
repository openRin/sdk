# Admin Console

`@openrin/plugin-admin-console` (plugin ID: `admin-console`) is the core Admin SPA console plugin. It registers the admin dashboard, unified site settings page, and pending database migration notices, and exposes the `dashboard:widgets` and `settings:sections` extension slots to other plugins.


## Screenshots

![Admin Console overview dashboard and sidebar navigation shell](/screenshots/admin-dashboard.webp)

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `admin-console` |
| **Package** | `@openrin/plugin-admin-console` |
| **Lock Status** | `"locked": true`, `"defaultEnabled": true` (Admin-only bundle) |
| **Injected Services** | `inject: ["admin"]` (`AdminRegistryService` from `@openrin/plugin-kernel/admin`) |
| **Backend APIs Consumed** | Provided by `@openrin/server`: `GET /v1/health`, `GET /v1/site`, `GET`/`PATCH /v1/admin/settings`, `GET /v1/admin/migrations`, `POST /v1/admin/migrations/apply`, `/v1/admin/tasks/*` |
| **Database Tables** | None; general site settings live in kernel `site_settings`, and the unified task ledger lives in kernel `background_jobs` (`0003_background_jobs.sql`) |

## Extending or Integrating

### 1. Add a Dashboard Widget (`dashboard:widgets`)

Rendered for admins (`sessionState.user?.role === "admin"`):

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

### 2. Contribute a Unified Settings Section (`settings:sections`)

Register the UI component in `admin.ts` (`props.form: SettingsFormState`) and pair it with `createJsonSettingsSection` from `@openrin/server/settings` in `server.ts` via the `admin:settings-sections` event:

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
import { createJsonSettingsSection } from "@openrin/server/settings";

interface MyFeatureSettings {
  enabled: boolean;
  apiKey?: string;
}

const myFeatureSection = createJsonSettingsSection<MyFeatureSettings>({
  id: "myFeature",
  key: "my_feature.config",
  defaults: { enabled: false, apiKey: "" },
  isPublic: false,
  secretField: "apiKey", // Preserves stored secret when omitted on save
});

export default defineServerPlugin({
  id: "my-feature",
  apply(ctx) {
    ctx.on("admin:settings-sections", (sections) => [...sections, myFeatureSection]);
  },
});
```

> [!TIP]
> `createJsonSettingsSection` also supports optional `toAdmin` (secret redaction/projection), `fromInput` (validation & normalization), and `afterWrite` hooks.

## Admin Routes & Built-in Slots

### Routes & Navigation

| Route Name | Path | Nav Section / Order | Access | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `dashboard` | `/` (`path: ""`) | `overview` / `1` | Authenticated | Displays system health (version, `RENDER_VERSION`), Cloudflare binding statuses, enabled module badges, and the `dashboard:widgets` slot |
| `tasks` | `/tasks` | `system` / `35` | Authenticated (RBAC-scoped by `permission`) | Unified background tasks and cache status page with status filters, pagination, debounced run-now, cooperative cancellation, safe retries, error inspection, and the `tasks:cache-panel` slot |
| `settings` | `/settings` | `system` / `40` | `adminOnly: true` | Hosts the unified settings form (`PluginSlot("settings:sections")`) with `AdminFloatingBar` dirty-state reset/save; dispatches `rin:settings-saved` after save |

### Built-in Slot Contributions

| Target Slot | Slot ID | Order | Behavior |
| :--- | :--- | :--- | :--- |
| `settings:sections` | `general-settings` | `1` | Site name, description, favicon (with crop upload and "use admin avatar" shortcut when `media` is enabled), default/enabled locales, site timezone (`i18n.timezone`), and collapsible CORS origins |
| `settings:sections` | `navigation-settings` | `2` | Explicit site navigation editor (persisted to `site.navigation`): reorder, toggle visibility, override localized labels, add inline SVG / image icons, desktop icon-only mode, tooltips, and custom links |
| `shell:notices` | `system-notices` | `10` | Shows a warning banner with one-click apply when an admin has pending D1 migrations (`migrationState.pending.length > 0`) |
| `root:overlay` | `unified-task-overlay` | `15` | Unified bottom-right floating overlay for active jobs, debounced countdowns, cache notices, and recent failures; hidden when idle, minimizable to a compact pill, and links to `/tasks` |

### 3. Integrate with the Unified Task Manager (`QueueService` & `admin:cache-notices`)

Plugins can pass metadata (`pluginId`, `title`, `permission`, `cacheScope`, `retryable`) to `queue.register(taskType, handler, meta)` and create batch or debounced jobs via `queue.startJob` / `queue.scheduleDebouncedJob`. Unmanaged queue messages are automatically tracked and propagate declared `cacheScopes`. Server plugins can subscribe to `admin:cache-notices` and `tasks:run-now` to surface cache warnings in the overlay and `/tasks` Cache tab and support immediate flushes.

## Reference (Navigation Model & Source Layout)

<details>
<summary>Expand site navigation data model (<code>site.navigation</code> &amp; <code>builtinNavItems</code>)</summary>

- **`GET /v1/admin/settings`**: returns `navigation: SiteNavItemConfig[] | null` (`null` means use SSR plugin registration order) together with host-resolved `builtinNavItems: BuiltinNavItemDTO[]` containing all enabled SSR plugin nav items and their localized labels.
- **`PATCH /v1/admin/settings`**: accepts `navigation: SiteNavItemConfig[] | null` (up to 50 items; `null` resets to defaults), persists to the public key `site.navigation`, and responds with `X-Rin-Cache-Scope: full` to invalidate site-wide caches. Server validation rules:
  - **Custom links**: must have a non-empty label (or localized labels) and use a safe internal path (`/` rejecting `//`) or `https://` / `http://` / `mailto:`.
  - **Icon (`icon`)**: inline `<svg>` (sanitized via `sanitizeSvg` from `@openrin/markdown/edge`) or safe `/` / `http://` / `https://` image URL, max `4096` chars.
  - **Icon-only (`iconOnly`)**: enabled only when a valid icon is present.
  - **Tooltip (`tooltip`)**: max `160` chars (auto-falls back to the item's label when `iconOnly` is enabled).
- **Rendering resolution**: `buildThemeNavItems` in `@openrin/theme-sdk` follows `site.navigation` in order when configured, omits built-in entries whose plugins are disabled, and automatically appends newly installed or enabled plugin nav items at the end.

</details>

<details>
<summary>Expand source layout</summary>

```text
packages/plugin-admin-console/
├── package.json
├── rin.plugin.json
└── src/
    ├── admin.ts                          # Admin entrypoint: routes, nav items, slots
    └── admin/
        ├── AdminSystemNotices.vue        # shell:notices pending migrations callout
        ├── DashboardPage.vue             # Dashboard + dashboard:widgets host
        ├── GeneralSettingsSection.vue    # General / i18n / CORS settings section
        ├── NavigationSettingsSection.vue # Site navigation settings section (site.navigation)
        └── SettingsPage.vue              # Unified settings form + settings:sections host
```

</details>
