# GitHub OAuth

`@openrin/plugin-oauth-github` (plugin ID: `oauth-github`) provides GitHub OAuth sign-in, automatic `member` user provisioning and account linking, and an admin settings section.

## Purpose & When to Enable

- **When to enable**: Enable when visitors or collaborators should sign in with their GitHub accounts (e.g., commenting, interactive islands, or team access).
- **Lock status**: Optional (`"locked": false`, `"defaultEnabled": true`). Can be toggled at runtime in Admin or excluded from `rin.config.ts`.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `oauth-github` |
| **Package** | `@openrin/plugin-oauth-github` |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts` |
| **Routes (`serverCapabilities.routes`)** | `/v1/auth/oauth` |
| **Events (`serverCapabilities.events`)** | `admin:settings-sections` |
| **Injected Services** | `router` |

### Server API Routes (`/v1/auth/oauth`)

| Method & Path | Description |
| :--- | :--- |
| `GET /v1/auth/oauth/providers` | Reads the isolate-cached (30s TTL) GitHub OAuth config and returns `{ providers: [{ id: "github", name: "GitHub" }] }` when `enabled && clientId && clientSecret` |
| `GET /v1/auth/oauth/github?redirect=/path` | Generates an anti-CSRF `state` token stored in 10-min HttpOnly cookies (`rin_oauth_state`, `rin_oauth_redirect`, rejecting open redirects) and redirects to GitHub with callback `${origin}/api/v1/auth/oauth/github/callback` |
| `GET /v1/auth/oauth/github/callback` | Validates `state`, exchanges the authorization code for a GitHub profile, signs in an existing linked active user or atomically creates a new `member` user (appending a random suffix on username collision) + `oauth_accounts` link + 14-day `rin_session` cookie, then redirects back |

### Settings Section (`admin:settings-sections`)

- **Section ID**: `oauth`
- **Storage Key**: `SETTING_KEYS.OAUTH_GITHUB` (`oauth.github`, private)
- **Stored Shape**: `{ enabled: boolean, clientId: string, clientSecret: string }`
- **Secret Handling**: Exposes `hasClientSecret: boolean` to the Admin UI; leaving `clientSecret` blank on save preserves the stored secret, and `afterWrite` calls `invalidateOAuthConfigCache(db)`.

## Database Tables & Migrations

No dedicated migrations. Reuses the kernel `users`, `oauth_accounts`, `sessions`, and `site_settings` tables from `0000_kernel.sql`.

## Admin UI, Settings & Slots

- **Settings Slot**: Registers `OAuthSettingsSection.vue` into `settings:sections` (ID: `oauth-github-settings`, `order: 55`) with enable toggle, Client ID, Client Secret, and callback URL helper.
- **Scoped Messages**: Registers `adminModules.mod_oauth_github` for `en`, `zh-CN`, `zh-TW`, and `ja` via `admin.addMessages`.

## Extending or Integrating

### 1. Discover Enabled OAuth Providers from a Client Island or Frontend

```ts
const res = await fetch("/api/v1/auth/oauth/providers");
const { providers } = (await res.json()) as {
  providers: Array<{ id: string; name: string }>;
};

const hasGitHub = providers.some((p) => p.id === "github");
if (hasGitHub) {
  const redirect = encodeURIComponent(window.location.pathname + window.location.search);
  const loginHref = `/api/v1/auth/oauth/github?redirect=${redirect}`;
  // Render a sign-in link pointing to loginHref
}
```

### 2. Follow the `OAuthProvider` Contract for Additional Providers

`src/provider/provider.ts` defines a clean interface you can follow when authoring community OAuth plugins (e.g., Google, OIDC, Discord) mounted under `/v1/auth/oauth/<provider>`:

```ts
export interface OAuthProfile {
  providerUserId: string;
  username: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  accessToken: string;
}

export interface OAuthProvider {
  readonly id: string;
  getAuthorizationUrl(redirectUri: string, state: string): string;
  exchangeCodeForProfile(code: string, redirectUri: string): Promise<OAuthProfile>;
}
```

## Source Layout

```text
packages/plugin-oauth-github/
├── package.json
├── rin-plugin.json
└── src/
    ├── server.ts                       # Server entrypoint: /v1/auth/oauth + settings section
    ├── admin.ts                        # Admin entrypoint: settings:sections slot + i18n
    ├── provider/
    │   ├── provider.ts                 # OAuthProvider / OAuthProfile interfaces
    │   └── github.ts                   # GitHub OAuth code exchange & profile fetch
    ├── server/
    │   ├── oauth.ts                    # /providers, /github, /github/callback routes
    │   ├── oauth-cache.ts              # 30s isolate config cache & invalidation
    │   └── settings.ts                 # createJsonSettingsSection("oauth")
    └── admin/
        └── OAuthSettingsSection.vue    # Admin Settings GitHub OAuth form card
```
