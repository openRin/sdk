# `@openrin/plugin-oauth-oidc`

Built-in multi-provider OAuth2 and OpenID Connect (OIDC) sign-in and account linking plugin for OpenRin (replaces `@openrin/plugin-oauth-github` with a built-in GitHub preset and automatic legacy migration from `oauth.github`).

## Exports

- `@openrin/plugin-oauth-oidc/server` — Server plugin registering the dynamic OAuth provider resolver, admin discovery test endpoint (`POST /v1/admin/oauth-oidc/discover`), and `oauthOidc` settings section
- `@openrin/plugin-oauth-oidc/admin` — Admin plugin contributing the OAuth2 / OIDC settings card (`settings:sections`, `order: 55`)
- `@openrin/plugin-oauth-oidc/rin.plugin.json` — Plugin manifest (`id: "oauth-oidc"`)

## Documentation

- English: [Generic OAuth2 / OIDC Login](../../docs/en_US/plugins/oauth-oidc.md)
- 简体中文：[通用 OAuth2 / OIDC 登录](../../docs/zh_CN/plugins/oauth-oidc.md)
