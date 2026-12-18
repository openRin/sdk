# GitHub OAuth

`@openrin/plugin-oauth-github` (plugin ID: `oauth-github`) is a thin OAuth provider plugin that registers GitHub with `@openrin/plugin-auth`'s generic OAuth2 engine (`auth.registerOAuthProvider(...)`) and contributes a GitHub OAuth configuration card to Admin Settings.

## Purpose & When to Enable

- **When to enable**: Enable when visitors or collaborators should sign in or link accounts with GitHub (e.g., commenting, interactive islands, or team access).
- **Lock status**: Optional (`"locked": false`, `"defaultEnabled": true`). Can be toggled at runtime in Admin or excluded from `rin.config.ts`.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `oauth-github` |
| **Package** | `@openrin/plugin-oauth-github` |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts` |
| **Services (`serverCapabilities.services`)** | `auth` (activates automatically on `/v1/auth/*` via AOT dispatch) |
| **Events (`serverCapabilities.events`)** | `admin:settings-sections` |
| **Injected Services** | `auth` |

### Server API Routes (Served by `@openrin/plugin-auth`)

Because `oauth-github` registers itself via `auth.registerOAuthProvider({ id: "github", ... })`, all HTTP routes are served by `@openrin/plugin-auth`'s generic OAuth2 engine (mounted under `/api`):

| Method & Path | Description |
| :--- | :--- |
| `GET /api/v1/auth/methods` | Includes `{ id: "github", kind: "oauth", label: "GitHub", startUrl: "/api/v1/auth/oauth/github", linkUrl: "/api/v1/auth/oauth/github?intent=link", supportsLink: true }` when configured |
| `GET /api/v1/auth/oauth/providers` | Returns `{ providers: [{ id: "github", name: "GitHub" }, ...] }` for all enabled OAuth providers |
| `GET /api/v1/auth/oauth/github?redirect=/path` | Generates an anti-CSRF `state` cookie and redirects to GitHub (`?intent=link` links to the signed-in account) |
| `GET /api/v1/auth/oauth/github/callback` | Validates `state`, exchanges the authorization code via `GitHubOAuthProvider`, signs in / provisions a `member` account (or links when `intent=link`), issues the `rin_session` cookie, emits `auth:after-login`, and redirects back |

## GitHub OAuth App Configuration

Create an OAuth App under GitHub **Settings → Developer settings → OAuth Apps → New OAuth App** with the following URLs:

| Field | Value |
| :--- | :--- |
| **Homepage URL** | `https://blog.example.com` |
| **Authorization callback URL** | `https://blog.example.com/api/v1/auth/oauth/github/callback` |

Copy the generated **Client ID** and **Client Secret**, then enable and save them in Admin Settings:

- **Admin configuration path**: `https://blog.example.com/admin/settings`

### Settings Section (`admin:settings-sections`)

- **Section ID**: `oauth` (shallow-merged with other OAuth plugins sharing `id: "oauth"`)
- **Storage Key**: `SETTING_KEYS.OAUTH_GITHUB` (`oauth.github`, private)
- **Stored Shape**: `{ enabled: boolean, clientId: string, clientSecret: string }`
- **Secret Handling**: Exposes `hasClientSecret: boolean` to the Admin UI; leaving `clientSecret` blank on save preserves the stored secret, and `afterWrite` calls `invalidateOAuthConfigCache(db)`.

## Database Tables & Migrations

No dedicated migrations. Reuses the kernel `users`, `oauth_accounts`, `sessions`, and `site_settings` tables from `0000_kernel.sql`.

## Admin UI, Settings & Slots

- **Settings Slot**: Registers `OAuthSettingsSection.vue` into `settings:sections` (ID: `oauth-github-settings`, `order: 55`) with enable toggle, Client ID, Client Secret, and callback URL helper.
- **Scoped Messages**: Registers `adminModules.mod_oauth_github` for `en`, `zh-CN`, `zh-TW`, and `ja` via `admin.addMessages`.

## Extending or Integrating

### 1. Discover Enabled Auth Methods or OAuth Providers

```ts
const res = await fetch("/api/v1/auth/methods");
const { methods } = (await res.json()) as {
  methods: Array<{ id: string; kind: string; label: string; startUrl?: string }>;
};

const github = methods.find((m) => m.id === "github");
if (github?.startUrl) {
  const redirect = encodeURIComponent(window.location.pathname + window.location.search);
  const loginHref = `${github.startUrl}?redirect=${redirect}`;
  // Render a sign-in link pointing to loginHref
}
```

### 2. Author Additional OAuth2/OIDC Provider Plugins

Follow the same thin-provider pattern using `OAuthProvider` and `OAuthProfile` from `@openrin/plugin-kernel/server`:

1. Implement `OAuthProvider` (`id`, `getAuthorizationUrl`, `exchangeCodeForProfile`).
2. Inject `["auth"]` in `defineServerPlugin` and register via `ctx.onDispose(auth.registerOAuthProvider({ ... }))`.
3. Declare `"services": ["auth"]` in `rin.plugin.json` (`serverCapabilities`) and optionally contribute a settings card under `id: "oauth"`.

## Source Layout

```text
packages/plugin-oauth-github/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                       # Thin server entrypoint: registers GitHub OAuth provider + settings section
    ├── admin.ts                        # Admin entrypoint: settings:sections slot + i18n
    ├── provider/
    │   └── github.ts                   # GitHub OAuthProvider implementation
    ├── server/
    │   ├── oauth-cache.ts              # 30s isolate config cache & invalidation
    │   └── settings.ts                 # createJsonSettingsSection("oauth")
    └── admin/
        └── OAuthSettingsSection.vue    # Admin Settings GitHub OAuth form card
```
