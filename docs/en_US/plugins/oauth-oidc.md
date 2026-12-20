# Generic OAuth2 / OIDC Login

`@openrin/plugin-oauth-oidc` provides zero-code multi-provider OAuth2 / OIDC login in Admin Settings (replacing legacy `oauth-github`), with no database migrations required.


## Screenshots

![Generic OAuth2 / OIDC login settings with preset provider buttons](/screenshots/plugin-oauth-admin.webp)

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `oauth-oidc` |
| **Package** | `@openrin/plugin-oauth-oidc` |
| **Lock Status** | Optional (`"defaultEnabled": true`) |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts` |
| **Dependencies** | `auth`, `router` (registers providers dynamically via `auth.registerOAuthProviderResolver`) |
| **Routes / Events** | `/v1/admin/oauth-oidc`, `admin:settings-sections` |
| **Storage Key** | `oauth.oidc.providers` in `site_settings` (`is_public = 0`, preserves `clientSecret`) |
| **Vs. `auth.md`** | Use this plugin for **Admin UI configuration**; for custom code-level providers or non-OAuth methods, see [Auth & Users](./auth.md) |

## Key Capabilities

- **One-Click Presets**: GitHub, Google, Microsoft, Discord, GitLab, OIDC Discovery, and Custom OAuth2.
- **OIDC Discovery & Test**: Enter an `Issuer URL` and click **Discover & Test** to fetch `/.well-known/openid-configuration` (up to 3 HTTPS redirects with per-hop SSRF checks, 128 KiB cap, bounded TTL cache: max 32 entries / 10 min).
- **PKCE S256 & Userinfo/ID Token Fallback**: Enables PKCE (`S256`) by default, supports `client_secret_post` / `client_secret_basic`, decodes TLS-returned JWT `id_token` claims when `userinfoUrl` is omitted, and supports dot-path claim mapping plus Discord CDN avatar derivation.
- **Automatic Legacy Migration**: Automatically maps legacy `oauth.github` to the `github` preset (preserving `clientSecret`) until `oauth.oidc.providers` is saved; `@openrin/cli` warns and skips duplicate legacy `openRin/plugin-oauth-oidc` entries in `RIN_PLUGINS`.

## Callback URL Quick Reference

Open **Admin → Settings → Security & Sign-in → Generic OAuth2 / OIDC** to manage providers. Every callback URL follows `https://<your-domain>/api/v1/auth/oauth/<provider-id>/callback` (with one-click copy in the editor):

| Provider / Preset | Default Slug | Callback URL (Redirect URI) | Key Notes |
| :--- | :--- | :--- | :--- |
| **GitHub** | `github` | `https://<your-domain>/api/v1/auth/oauth/github/callback` | Enter Client ID and Client Secret |
| **Google** | `google` | `https://<your-domain>/api/v1/auth/oauth/google/callback` | Select **Web application** client type |
| **Microsoft** | `microsoft` | `https://<your-domain>/api/v1/auth/oauth/microsoft/callback` | Entra App registrations (Web) |
| **Discord** | `discord` | `https://<your-domain>/api/v1/auth/oauth/discord/callback` | Built-in `identify email` scopes & CDN avatar URLs |
| **GitLab** | `gitlab` | `https://<your-domain>/api/v1/auth/oauth/gitlab/callback` | Enable `openid`, `email`, `profile`; self-hosted supported |
| **OIDC Discovery** | e.g. `authentik` | `https://<your-domain>/api/v1/auth/oauth/authentik/callback` | For Authentik / Keycloak / Authelia / Okta |
| **Custom OAuth2** | custom slug | `https://<your-domain>/api/v1/auth/oauth/<slug>/callback` | Manual endpoints, token auth method & dot-path claims |

<details>
<summary>Expand step-by-step console setup guides (all 7 providers)</summary>

### GitHub

1. In GitHub, open **Settings → Developer settings → OAuth Apps → New OAuth App**.
2. Set **Authorization callback URL** to `https://<your-domain>/api/v1/auth/oauth/github/callback`.
3. Choose the **GitHub** preset in Admin Settings, enter your **Client ID** and **Client Secret**, and save.

### Google

1. In Google Cloud Console, go to **APIs & Services → Credentials → Create OAuth client ID** (**Web application**).
2. Add `https://<your-domain>/api/v1/auth/oauth/google/callback` to **Authorized redirect URIs**.
3. Choose the **Google** preset in Admin Settings, enter your **Client ID** and **Client Secret**, and save.

### Microsoft

1. In Microsoft Entra admin center, open **App registrations → New registration**.
2. Set the Web Redirect URI to `https://<your-domain>/api/v1/auth/oauth/microsoft/callback`.
3. Create a secret under **Certificates & secrets**, select the **Microsoft** preset, and enter your credentials.

### Discord

1. In the Discord Developer Portal, create an application and open **OAuth2**.
2. Add redirect URI `https://<your-domain>/api/v1/auth/oauth/discord/callback`.
3. Choose the **Discord** preset and enter your **Client ID** and **Client Secret**.

### GitLab

1. In GitLab (`gitlab.com` or self-hosted), create an OAuth application under **User Settings / Admin → Applications**.
2. Set callback URL to `https://<your-domain>/api/v1/auth/oauth/gitlab/callback` and enable `openid`, `email`, and `profile` scopes.
3. Choose the **GitLab** preset. For self-hosted GitLab, expand **Advanced settings (optional)** and point the URLs to your instance.

### OIDC Discovery (Authentik / Keycloak / Authelia / Okta)

1. Choose the **OIDC Discovery** preset and assign a slug (e.g. `authentik` or `keycloak`).
2. Enter the **Issuer URL** (e.g. `https://auth.example.com/application/o/rin`) and click **Discover & Test** to auto-fill endpoints (and enable PKCE S256 if supported) with inline diagnostics.
3. Enter your **Client ID** and **Client Secret** (public PKCE clients may omit the secret when **PKCE S256** is enabled).

### Custom OAuth2

Selecting **Custom OAuth2** expands **Advanced settings (optional)** (while **User profile field mapping** stays collapsed unless custom claims are configured):

- **Authorization URL**, **Token URL**, and optional **Userinfo URL** (must be public `https://` URLs)
- **Scopes** and **Token auth method** (`client_secret_post` or `client_secret_basic`)
- **Claim mapping**: Supports dot-paths (e.g. `data.user.id`, `profile.email`) with OIDC/OAuth2 fallbacks (`sub` / `id`, `preferred_username` / `username`, `name`, `email`, `picture` / `avatar_url`).

</details>

## Security Best Practices

- **Keep PKCE (S256) Enabled**: Leave PKCE enabled unless integrating with a legacy OAuth2 server that rejects `code_challenge`.
- **Restrict Self Sign-Up**: `Allow new user sign-up` is disabled by default; if enabled, keep the default role at least privilege (`member`).
- **HTTPS & SSRF Protection**: Saved URLs and discovered OIDC endpoints reject non-HTTPS schemes, URL credentials, loopback/private/link-local IPv4 & IPv6 ranges, and cloud metadata hosts.
- **Secret Handling**: Raw client secrets are never returned to browsers; leaving the field blank preserves the stored secret.
