# Generic OAuth2 / OIDC Login

`oauth-oidc` (`@openrin/plugin-oauth-oidc`) is the built-in OpenRin SDK plugin for connecting GitHub and any number of OAuth2 / OpenID Connect (OIDC) identity providers — including Google, Microsoft, Discord, GitLab, Authentik, Keycloak, Authelia, Okta, and custom OAuth2 servers. It replaces the former standalone `oauth-github` plugin.

Once configured, enabled providers automatically appear on the **Admin Login** page and in **Profile → Connected Accounts**, with zero database migrations required. Existing `oauth.github` configurations are migrated automatically at runtime and in Admin Settings with secrets preserved.

## Features

- **Dynamic Multi-Provider Registry**: Registers any number of OAuth2 / OIDC providers dynamically via `auth.registerOAuthProviderResolver`.
- **One-Click Presets**: Built-in presets for **GitHub**, **Google**, **Microsoft**, **Discord**, **GitLab**, **OIDC Discovery**, and **Custom OAuth2**.
- **OIDC Discovery & One-Click Test**: Provide an `Issuer URL` and click **Discover & Test** to fetch `/.well-known/openid-configuration` over HTTPS, auto-fill endpoints, and see immediate success or diagnostic feedback (supports up to 3 safe HTTPS redirects with per-hop SSRF validation, a 128 KiB response cap, and a bounded TTL cache: max 32 entries, 10-minute TTL).
- **PKCE S256 & Flexible Client Auth**: Enables PKCE (`S256`) by default and supports both `client_secret_post` and `client_secret_basic` token authentication methods.
- **Userinfo + ID Token Fallback**: Fetches `userinfo_endpoint` when configured and also decodes JWT `id_token` claims returned over TLS from the token endpoint (allowing OIDC providers without a userinfo endpoint). Supports nested dot-path claim mapping and Discord CDN avatar URL derivation.
- **Secret Preservation**: Stored privately in `site_settings` under `oauth.oidc.providers` (`is_public = 0`). Raw client secrets are never returned to the Admin UI and are preserved automatically when omitted on save.

## Setup & Legacy Migration

`@openrin/plugin-oauth-oidc` is bundled with the OpenRin SDK and enabled by default. Open **Admin → Settings → Security & Sign-in → Generic OAuth2 / OIDC** to manage all providers.

- **Automatic `oauth-github` Migration**: When `oauth.oidc.providers` is not yet stored in `site_settings` but legacy `oauth.github` exists, the plugin automatically exposes it as the `github` preset and preserves its stored `clientSecret` on first save. Once `oauth.oidc.providers` is saved (even as an empty list), legacy fallback stops so deleted providers never reappear.
- **Duplicate External Spec Guard**: If `RIN_PLUGINS` still references the former external `openRin/plugin-oauth-oidc` repo, `@openrin/cli` logs a warning and skips the duplicate instead of failing the build.

## Callback URL Format

Each provider's redirect URI is derived from its slug ID:

```text
https://<your-domain>/api/v1/auth/oauth/<provider-id>/callback
```

Examples:

- Google (`google`): `https://blog.example.com/api/v1/auth/oauth/google/callback`
- Authentik (`authentik`): `https://blog.example.com/api/v1/auth/oauth/authentik/callback`

The Admin editor displays the exact live Callback URL with a one-click Copy button.

## Provider Setup Guides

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
3. Choose the **Discord** preset and enter your **Client ID** and **Client Secret**. The preset automatically configures `identify email` scopes and derives Discord CDN avatar URLs.

### GitLab

1. In GitLab (`gitlab.com` or self-hosted), create an OAuth application under **User Settings / Admin → Applications**.
2. Set callback URL to `https://<your-domain>/api/v1/auth/oauth/gitlab/callback` and enable `openid`, `email`, and `profile` scopes.
3. Choose the **GitLab** preset. For self-hosted GitLab, expand **Advanced settings (optional)** and point the URLs to your instance.

### OIDC Discovery (Authentik / Keycloak / Authelia / Okta)

1. Choose the **OIDC Discovery** preset and assign a slug (e.g. `authentik` or `keycloak`).
2. Enter the **Issuer URL** (e.g. `https://auth.example.com/application/o/rin`) and click **Discover & Test** — authorization, token, and userinfo endpoints are filled automatically (and PKCE S256 is enabled if supported), with clear inline success or error details.
3. Enter your **Client ID** and **Client Secret** (public PKCE clients may omit the client secret when **PKCE S256** is enabled).

### Custom OAuth2

Selecting **Custom OAuth2** expands **Advanced settings (optional)** (while **User profile field mapping** stays collapsed by default unless custom claims are configured), so you can configure:

- **Authorization URL**, **Token URL**, and optional **Userinfo URL** (must be public `https://` URLs)
- **Scopes** and **Token auth method** (`client_secret_post` or `client_secret_basic`)
- **Claim mapping**: Supports dot-paths (e.g. `data.user.id`, `profile.email`) with sensible OIDC/OAuth2 fallbacks (`sub` / `id`, `preferred_username` / `username`, `name`, `email`, `picture` / `avatar_url`).

## Security Best Practices

- **Keep PKCE (S256) Enabled**: Leave PKCE enabled unless integrating with a legacy OAuth2 server that rejects `code_challenge` parameters.
- **Restrict Self Sign-Up**: `Allow new user sign-up` is disabled by default so only existing or explicitly linked accounts can sign in. If you enable sign-up, keep the default role at least privilege (`member`).
- **HTTPS & SSRF Protection**: Both saved URLs and discovered OIDC endpoints reject non-HTTPS schemes, credentials in URLs, loopback/private/link-local IPv4 & IPv6 ranges, and cloud metadata hosts.
- **Secret Handling**: Client secrets are stored privately in D1 and never returned to browsers. Leaving the password field blank while editing preserves the stored secret.
