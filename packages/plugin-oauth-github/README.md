# `@openrin/plugin-oauth-github`

GitHub OAuth sign-in, automatic account creation/linking, and Admin Settings section for OpenRin applications.

## Exports

- `@openrin/plugin-oauth-github/server` — Server plugin mounting `/v1/auth/oauth` (`/providers`, `/github`, `/github/callback`) and the `oauth` settings section
- `@openrin/plugin-oauth-github/admin` — Admin plugin contributing the GitHub OAuth settings card to `settings:sections`
- `@openrin/plugin-oauth-github/rin.plugin.json` — Plugin manifest (`id: "oauth-github"`)

## Documentation

- English: [GitHub OAuth](../../docs/en_US/plugins/oauth-github.md)
- 简体中文：[GitHub OAuth](../../docs/zh_CN/plugins/oauth-github.md)
