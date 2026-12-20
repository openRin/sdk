# Themes Manager

`@openrin/plugin-themes` (plugin ID: `themes`) provides the theme switching and appearance settings API, an Admin **Themes & Appearance** configuration page, and an active-theme dashboard widget.

> [!TIP]
> To build a custom theme (`RinTheme` contract, slots, and styling rules), see [Theme Development](/en/plugins/theme-development).


## Screenshots

![Themes Manager appearance console for previewing and switching themes](/screenshots/admin-appearance.webp)

## Purpose & When to Enable

- **When to enable**: Enable when your application bundles one or more `@openrin/theme-sdk` themes (`kind: "theme"`) and admins should switch themes or customize appearance parameters from the UI.
- **Lock status**: Optional (`"locked": false`, `"defaultEnabled": true`). Omit for headless or API-only apps.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `themes` |
| **Package** | `@openrin/plugin-themes` |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts` |
| **Routes (`serverCapabilities.routes`)** | `/v1/admin/theme` |
| **Injected Services** | Required: `router`; reads bundled `readonly ThemeMetadata[]` from `ctx.service("themes")` provided by `@openrin/server` |
| **Storage (`site_settings`)** | `theme.active`, `theme.settings.<themeId>` (both `isPublic: true`) |

### Server API Routes (`/v1/admin/theme`)

| Method & Path | Permission | Description |
| :--- | :--- | :--- |
| `PATCH /v1/admin/theme` | `requirePermission("site:manage")` | Validates `{ activeThemeId, themeSettings }` with `UpdateThemeSchema`, sanitizes values via `resolveThemeSettings(matched.settingsSchema, input.themeSettings)`, atomically writes `theme.active` and `theme.settings.<themeId>` with a `cacheEpoch` bump, and returns `{ ok: true, activeThemeId, themeSettings, cacheEpoch }` |

## Admin UI, Routes & Slots

| Kind | ID / Name | Path / Slot | Access / Order | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| Route & Nav | `themes` | `/themes` | `adminOnly: true`, `appearance` / `65` | Lists bundled themes with localized metadata, renders dynamic forms from `settingsSchema`, and persists via `PATCH /v1/admin/theme` |
| Dashboard Slot | `themes:active-widget` | `dashboard:widgets` | `order: 20` | Displays the currently active theme name, version, and quick link on the Dashboard |

## Extending or Integrating

Any theme package with `"kind": "theme"` in `rin.plugin.json` and a `ThemeMetadata` export (`settingsSchema`, using **`defaultValue`** for field defaults) is automatically discovered by `@openrin/cli`:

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
      defaultValue: "#2563eb",
    },
    {
      key: "showSidebar",
      label: "Show Sidebar",
      type: "boolean",
      defaultValue: true,
    },
  ],
};
```

During SSR rendering, your theme reads the validated values directly from `site.themeSettings` (e.g., `site.themeSettings.accentColor`).

<details>
<summary>Expand source layout</summary>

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

</details>
