# `@openrin/plugin-notifications`

Unified asynchronous notification hub with built-in Webhook, Resend, and Cloudflare Email Sending providers, Cloudflare Queue fan-out, and extensible plugin events/providers.

## Exports

- `@openrin/plugin-notifications/server` — Server plugin mounting `/v1/admin/notifications`, registering built-in providers/events and Queue handlers
- `@openrin/plugin-notifications/admin` — Admin plugin registering `/notifications` channel management UI
- `@openrin/plugin-notifications/migrations` — D1 migration (`0001_init_notifications.sql`) creating `notification_channels`
- `@openrin/plugin-notifications/rin-plugin.json` — Plugin manifest (`id: "notifications"`)

## Documentation

- English: [Notifications](../../docs/en_US/plugins/notifications.md)
- 简体中文：[通知中心](../../docs/zh_CN/plugins/notifications.md)
