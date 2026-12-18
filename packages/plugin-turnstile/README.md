# `@openrin/plugin-turnstile`

Cloudflare Turnstile human verification DI service (`turnstile`) and Admin Settings section for public forms and submissions.

## Exports

- `@openrin/plugin-turnstile/server` — Server plugin providing `Services["turnstile"]` (`verify`, `verifyWithConfig`) and the `turnstile` settings section
- `@openrin/plugin-turnstile/admin` — Admin plugin contributing the Turnstile configuration card to `settings:sections`
- `@openrin/plugin-turnstile/rin-plugin.json` — Plugin manifest (`id: "turnstile"`, `providesServices: ["turnstile"]`)

## Documentation

- English: [Cloudflare Turnstile](../../docs/en_US/plugins/turnstile.md)
- 简体中文：[Turnstile 人机验证](../../docs/zh_CN/plugins/turnstile.md)
