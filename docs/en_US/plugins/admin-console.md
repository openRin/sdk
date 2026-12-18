# Admin Console

`@openrin/plugin-admin-console` (plugin ID: `admin-console`) is the core Admin SPA console plugin. It registers the admin dashboard, unified site settings page, and top-level pending database migration notices, and exposes the `dashboard:widgets` and `settings:sections` extension slots to other plugins.

## Purpose & When to Enable

- **When to enable**: Include in every application using `@openrin/admin-app`.
- **Lock status**: Declared with `"locked": true` and `"defaultEnabled": true` in `rin.plugin.json`. It is an admin-only plugin with no server bundle.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `admin-console` |
| **Package** | `@openrin/plugin-admin-console` |
| **Entrypoint** | `admin`: `./src/admin.ts` (no `server` / `ssr` / `migrations`) |
| **Injected Services** | `inject: ["admin"]` (`AdminRegistryService` from `@openrin/plugin-kernel/admin`) |
| **Backend APIs Consumed** | Provided by `@openrin/server`: `GET /v1/health`, `GET /v1/site`, `GET`/`PATCH /v1/admin/settings`, `GET /v1/admin/migrations`, `POST /v1/admin/migrations/apply` |

## Database Tables & Migrations

None. General site settings are persisted in the kernel `site_settings` table managed by `@openrin/server`.

## Admin UI, Routes & Slots

### Routes & Navigation

| Route Name | Path | Nav Section / Order | Access | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `dashboard` | `/` (`path: ""`) | `overview` / `1` | Authenticated | Displays system health (version, `RENDER_VERSION`), Cloudflare binding statuses (D1, R2, Site Mirror, Queue, Images, Rate Limiter, Workers AI, Analytics Engine), enabled module badges, and the admin-only `dashboard:widgets` slot |
| `settings` | `/settings` | `system` / `40` | `adminOnly: true` | Hosts the unified settings form (`SettingsPage.vue`), renders `PluginSlot("settings:sections")`, provides dirty-state tracking with `AdminFloatingBar` reset/save, and dispatches `window.dispatchEvent(new CustomEvent("rin:settings-saved"))` after save |

### Slot Contributions

| Target Slot | Slot ID | Order | Component | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `settings:sections` | `general-settings` | `1` | `GeneralSettingsSection.vue` | Site name, description, favicon (with crop upload and "use admin avatar" shortcut when `media` is enabled), default/enabled locales, site timezone (`i18n.timezone`, auto-following default locale when unset), and collapsible CORS origins |
| `settings:sections` | `navigation-settings` | `2` | `NavigationSettingsSection.vue` | Explicit site navigation editor (persisted to `site.navigation`): reorder, toggle visibility, override localized labels, configure inline SVG / image icons, desktop icon-only mode, and hover tooltips for built-in and custom links, or reset to defaults |
| `shell:notices` | `system-notices` | `10` | `AdminSystemNotices.vue` | Renders a warning banner with one-click apply when an admin has pending D1 migrations (`migrationState.pending.length > 0`) |

### Slots Hosted for Other Plugins

- **`dashboard:widgets`**: Rendered for admins (`sessionState.user?.role === "admin"`).
- **`settings:sections`**: Receives `:slot-props="{ form }"` (`SettingsFormState`) so plugins participate in the unified dirty-check and save bar.

### Site Navigation Data Model (`site.navigation` & `builtinNavItems`)

- **`GET /v1/admin/settings`** returns `navigation: SiteNavItemConfig[] | null` (`null` means use SSR plugin registration order) together with host-resolved `builtinNavItems: BuiltinNavItemDTO[]` containing all enabled SSR plugin nav items and their localized labels.
- **`PATCH /v1/admin/settings`** accepts `navigation: SiteNavItemConfig[] | null` (up to 50 items; `null` resets to defaults), persists to the public setting key `site.navigation`, and responds with `X-Rin-Cache-Scope: full` to invalidate site-wide caches. Custom links must have a non-empty label (or localized labels) and use a safe internal path (`/` rejecting `//`) or `https://` / `http://` / `mailto:`. Both built-in and custom items may configure `icon` (inline `<svg>` sanitized via `sanitizeRenderedHtml` or a safe `/`, `http://`, or `https://` image URL, max 4096 chars), `iconOnly` (enabled only when a valid icon is present), and `tooltip` (max 160 chars).
- **Rendering resolution**: `buildThemeNavItems` in `@openrin/theme-sdk` follows `site.navigation` in order when configured, omits built-in entries whose plugins are disabled, maps `iconSvg` / `iconUrl` / `iconOnly` / `tooltip` (auto-falling back to the item's label when `iconOnly` is enabled), and automatically appends newly installed or enabled plugin nav items at the end.

## Extending or Integrating

### 1. Add a Dashboard Widget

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

### 2. Contribute a Unified Settings Section

Register the UI component in `admin.ts` under `settings:sections` and register the matching server-side `AdminSettingsSection` via the `admin:settings-sections` event in `server.ts`:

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

export default defineServerPlugin({
  id: "my-feature",
  apply(ctx) {
    ctx.on("admin:settings-sections", (sections) => [
      ...sections,
      {
        id: "myFeature",
        read({ byKey }) {
          return { enabled: byKey.get("my_feature.enabled") === "true" };
        },
        write({ input, updates }) {
          updates.push({
            key: "my_feature.enabled",
            value: Boolean(input.enabled),
            isPublic: false,
          });
        },
      },
    ]);
  },
});
```

## Source Layout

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
