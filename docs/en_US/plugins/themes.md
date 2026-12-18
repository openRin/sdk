# Themes Manager

`@openrin/plugin-themes` (plugin ID: `themes`) provides the theme switching and appearance settings API, an Admin **Themes & Appearance** configuration page, and an active-theme dashboard widget.

## Purpose & When to Enable

- **When to enable**: Enable when your application bundles one or more `@openrin/theme-sdk` themes (`kind: "theme"`) and admins should switch themes or customize theme parameters from the UI.
- **Lock status**: Optional (`"locked": false`, `"defaultEnabled": true`). Can be omitted for headless or API-only apps.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `themes` |
| **Package** | `@openrin/plugin-themes` |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts` |
| **Routes (`serverCapabilities.routes`)** | `/v1/admin/theme` |
| **Injected Services** | Required: `router`; reads the bundled `readonly ThemeMetadata[]` from `ctx.service("themes")` provided by `@openrin/server` |

### Server API Routes (`/v1/admin/theme`)

| Method & Path | Permission | Description |
| :--- | :--- | :--- |
| `PATCH /v1/admin/theme` | `requirePermission("site:manage")` | Validates `{ activeThemeId, themeSettings }` with `UpdateThemeSchema`, verifies the theme is registered, sanitizes settings via `resolveThemeSettings(matched.settingsSchema, input.themeSettings)` from `@openrin/theme-sdk`, atomically writes `theme.active` and `theme.settings.<themeId>` (public) with a `cacheEpoch` bump, and returns `{ ok: true, activeThemeId, themeSettings, cacheEpoch }` |

## Database Tables & Migrations

No dedicated migrations. Stored in the kernel `site_settings` table:

- `SETTING_KEYS.THEME_ACTIVE` (`theme.active`, `isPublic: true`)
- `${SETTING_KEYS.THEME_SETTINGS_PREFIX}${themeId}` (`theme.settings.<id>`, `isPublic: true`)

## Admin UI, Routes & Slots

| Kind | ID / Name | Path / Slot | Access / Order | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| Route & Nav | `themes` | `/themes` | `adminOnly: true`, `appearance` / `65` | Lists bundled themes with localized metadata, renders dynamic forms from the selected theme's `settingsSchema`, and persists via `PATCH /v1/admin/theme` |
| Dashboard Slot | `themes:active-widget` | `dashboard:widgets` | `order: 20` | Displays the currently active theme name, version, and quick link on the Dashboard |

## Extending or Integrating

Any theme package with `"kind": "theme"` in `rin.plugin.json` and a `ThemeMetadata` export (`settingsSchema`) is automatically discovered by `@openrin/cli` and editable inside **Themes & Appearance** with zero changes to `plugin-themes`:

```json
// themes/my-theme/rin.plugin.json
{
  "manifestVersion": 2,
  "id": "my-theme",
  "kind": "theme",
  "name": "My Theme",
  "version": "1.0.0",
  "entry": "./src/index.tsx",
  "meta": "./src/meta.ts",
  "styles": "./src/styles/theme.less"
}
```

```ts
// themes/my-theme/src/meta.ts
import type { ThemeMetadata } from "@openrin/contracts/lite";

export const themeMeta: ThemeMetadata = {
  id: "my-theme",
  name: "My Theme",
  description: "Minimal edge-first theme",
  version: "1.0.0",
  author: "Community",
  settingsSchema: [
    {
      key: "accentColor",
      label: "Accent Color",
      type: "color",
      default: "#2563eb",
    },
    {
      key: "showSidebar",
      label: "Show Sidebar",
      type: "boolean",
      default: true,
    },
  ],
};
```

During SSR rendering, your theme reads the validated values directly from `site.themeSettings` (e.g., `site.themeSettings.accentColor`).

## Source Layout

```text
packages/plugin-themes/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                  # Server entrypoint: PATCH /v1/admin/theme
    ├── admin.ts                   # Admin entrypoint: /themes route, nav & widget slot
    └── admin/
        ├── ActiveThemeWidget.vue  # dashboard:widgets active theme card
        ├── ThemesPage.vue         # Theme switcher & dynamic schema settings UI
        ├── use-themes-page.ts     # Page state and submission logic
        └── themes.less            # Theme manager styles
```
