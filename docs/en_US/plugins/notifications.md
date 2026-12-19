# Notifications

`@openrin/plugin-notifications` (plugin ID: `notifications`) is OpenRin's unified asynchronous notification hub. It ships built-in Webhook, Resend, and Cloudflare Email Sending providers, supports template rendering, Cloudflare Queue execution with automatic fan-out, and lets any plugin register custom events or third-party delivery channels (Telegram, Slack, Discord, etc.).

## Purpose & When to Enable

- **When to enable**: Enable whenever application events (comments, incident alerts, form submissions, moderation queues) should alert admins or team members via email, webhooks, or chat tools.
- **Lock status**: Optional (`"locked": false`, `"defaultEnabled": true`). Disabling preserves `notification_channels`; purging removes the table cleanly.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `notifications` |
| **Package** | `@openrin/plugin-notifications` |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts`, `migrations`: `./src/migrations.ts` |
| **Routes (`serverCapabilities.routes`)** | `/v1/admin/notifications` |
| **Events (`serverCapabilities.events`)** | `admin:settings-sections` (legacy `webhook` settings section) |
| **Capabilities (`serverCapabilities.services`)** | `["queue", "notifier"]` |
| **Injected Services** | Required: `router`, `notifier`; Optional: `queue` |
| **Owned Tables** | `["notification_channels"]` |

### Built-in Delivery Providers

| Provider ID | Category | Config Schema Fields | Behavior |
| :--- | :--- | :--- | :--- |
| `webhook` | `webhook` | `url` (required), `secret` (secret), `headersJson` | HTTP POST JSON (8s timeout) with `X-Rin-Event`; adds `X-Rin-Signature: sha256=<hmac>` when `secret` is set |
| `email-resend` | `email` | `apiKey` (secret, required), `from` (required), `to` (`stringArray`), `replyTo` | Sends HTML + plaintext email via the Resend HTTP API; supports single-recipient `recipientOverride` and `Idempotency-Key` request header deduplication |
| `email-cloudflare` | `email` | `from` (required), `fromName`, `to` (`stringArray`), `replyTo`, `accountId`, `apiToken` (secret) | Auto-discovers native Cloudflare Worker `send_email` bindings (`resolveEmailBinding`: preferred `EMAIL`, `SEND_EMAIL`, `CF_EMAIL`, `RIN_EMAIL`, plus any arbitrary binding name; excludes Queue bindings); falls back to Cloudflare Email Sending REST API; surfaces `.code` diagnostics (`[E_RECIPIENT_PLAN_RESTRICTED]`, etc.); both modes support `recipientOverride` |

#### Cloudflare Native `send_email` Binding (`wrangler.jsonc` or Dashboard)

To send via a native Cloudflare Workers binding (no `accountId` or `apiToken` required), attach a `send_email` binding in Cloudflare Workers Dashboard (any binding name works; Rin auto-discovers it) or declare it in `wrangler.jsonc`. `resolveEmailBinding` checks `EMAIL`, `SEND_EMAIL`, `CF_EMAIL`, and `RIN_EMAIL` first, then scans remaining bindings while excluding Queues and other Cloudflare services:

```jsonc
{
  "send_email": [
    {
      "name": "EMAIL",
      "destination_address": "admin@blog.example.com"
    }
  ]
}
```

### Built-in Events & Queue Handlers

- **Built-in event**: `test.ping` (manual test event with localized `zh-CN` / `zh-TW` / `ja` / `en` default templates and variables `siteName`, `title`, `content`, `url`, `timestamp`, `timestampIso`).
- **Timezone, origin & template rendering**: Delivery reads the site's `i18n.config` (`defaultLocale` and optional `timezone`) in a single query and formats `{{timestamp}}` as `YYYY-MM-DD HH:mm:ss (UTC±H)` using the configured timezone (or locale fallback such as `zh-CN → Asia/Shanghai`, `ja → Asia/Tokyo`, `en → UTC`), while preserving `{{timestampIso}}` and the default webhook JSON payload `timestamp` as ISO-8601. Callers (and `/channels/:id/test`) may pass an optional `siteOrigin` fallback when `env.SITE_ORIGIN` is unset; HTML email bodies safely HTML-escape text and automatically linkify `http(s)://` URLs into clickable `<a>` links while keeping plaintext bodies unmodified. Templates resolve in order: per-event channel override > channel default override > `eventDef.defaultTemplates[locale]` > `eventDef.defaultTemplate` > localized generic fallback.
- **Subscription rules & direct recipient email delivery**:
  - Events with `optInOnly: true` (such as `entry.published`) never match `"*"` wildcard channels and require explicit subscription on each channel.
  - Events with `audience: "recipient"` (or payloads containing `recipientEmail`, such as comment reply/approval notices) automatically reuse an enabled email channel with `recipientOverride` so only that visitor receives the email (never broadcast to admin recipient lists, webhook channels, or legacy webhooks). Candidate ordering prefers: (1) channels explicitly listing the event or defining a custom template for it, (2) dedicated visitor-only channels (`events: []`) or non-`email-cloudflare` providers (such as `email-resend`), and (3) remaining enabled email channels. If delivery fails due to Cloudflare recipient restrictions (`E_RECIPIENT_PLAN_RESTRICTED` / `E_RECIPIENT_NOT_ALLOWED`) or on a non-explicit channel, the dispatcher automatically falls back to the next enabled email channel. It forwards `idempotencyKey` (as Resend `Idempotency-Key`) and supports `dedupeAgainstAdminChannel: true` to skip addresses already covered by an enabled admin email channel. Failures for a single visitor email never throw and never overwrite the channel's `last_status`.
- **Queue tasks**:
  - `notifications:dispatch` (plus legacy alias `webhook`): queries enabled matching channels; when more than `5` channels match and `TASK_QUEUE` is bound, fans out via `sendBatch` to `notifications:send-channel`; otherwise dispatches in parallel and batch-updates `last_status`, `last_error`, `last_sent_at`.
  - `notifications:send-channel`: delivers to a single `channelId`.
  - Falls back to legacy `SETTING_KEYS.WEBHOOK_CONFIG` if no enabled `webhook` channel exists.

### Server API Routes (`/api/v1/admin/notifications`)

All routes enforce `requirePermission("site:manage")` and `cacheScopeMiddleware("none")`:

| Method & Path | Description |
| :--- | :--- |
| `GET /api/v1/admin/notifications/meta` | Lists registered `providers` (including `configSchema` and live `runtimeStatus`) and `events` (including `optInOnly`, `audience`, locale-resolved `defaultTemplate`, and `defaultTemplates`) |
| `GET /api/v1/admin/notifications/channels` | Lists channels with `secret` fields masked and indicated via `setSecrets` |
| `POST /api/v1/admin/notifications/channels` | Creates a notification channel |
| `PUT /api/v1/admin/notifications/channels/:id` | Updates a channel (blank `secret` fields preserve previously saved secrets) |
| `PATCH /api/v1/admin/notifications/channels/:id/toggle` | Toggles `enabled` on/off |
| `DELETE /api/v1/admin/notifications/channels/:id` | Deletes a channel |
| `POST /api/v1/admin/notifications/channels/:id/test` | Sends a live test using the event's `samplePayload` (works even if channel is disabled) |

## Database Tables & Migrations

`src/migrations.ts` (`0001_init_notifications.sql`) creates one owned table:

- **`notification_channels`**: `id`, `name`, `provider_id`, `enabled`, `events_json` (default `'["*"]'`), `config_json`, `templates_json`, `last_status`, `last_error`, `last_sent_at`, `created_at`, `updated_at`, indexed on `provider_id` and `enabled`.

## Admin UI, Routes & Navigation

- **Route & Nav**: Registers `/admin/notifications` (`https://blog.example.com/admin/notifications`, `name: "notifications"`, nav section `system`, `order: 25`), rendering the channel management UI with schema-driven provider config dialogs (`ChannelEditorDialog.vue` / `ChannelDriverFields.vue`), event subscription checklists (excluding `audience: "recipient"` events and badging `optInOnly` events as Opt-in), per-event built-in template customization (including recipient email events on email channels), and one-click test sends.

## Extending or Integrating

### 1. Register Custom Domain Events and Trigger Notifications

```ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "incidents",
  inject: { required: ["router"], optional: ["notifier"] },
  apply(ctx) {
    ctx.inject(["notifier"], (nCtx) => {
      const notifier = nCtx.require("notifier");
      const disposer = notifier.registerEvent?.({
        id: "incident.created",
        name: "Incident Created",
        i18n: {
          "zh-CN": { name: "新建故障告警", description: "当服务监测触发故障时发送通知" },
        },
        variables: ["siteName", "service", "severity", "url"],
        samplePayload: { service: "API Gateway", severity: "critical" },
        defaultTemplate: {
          subject: "[{{siteName}}] Incident: {{service}}",
          body: "Service {{service}} reported {{severity}} status.\nTime: {{timestamp}}",
        },
        defaultTemplates: {
          "zh-CN": {
            subject: "[{{siteName}}] 服务故障告警：{{service}}",
            body: "服务 {{service}} 上报了 {{severity}} 状态。\n时间：{{timestamp}}",
          },
        },
      });
      if (disposer) nCtx.onDispose(disposer);
    });

    // Trigger asynchronously from any route or job:
    // await ctx.service("notifier")?.notify("incident.created", { service: "API", severity: "critical" });
  },
});
```

> Include `"notifier"` in `serverCapabilities.services` inside your plugin's `rin.plugin.json`. AOT dispatch mounts your plugin both for `/api/v1/admin/notifications` and inside `API_QUEUE_PLUGIN_IDS` so Cloudflare Queue workers have your custom events (`defaultTemplates`, `extractVars`) and providers registered during `notifications:dispatch`.

### 2. Register a Custom Delivery Provider (e.g., Slack)

```ts
import { defineServerPlugin, type NotificationProviderDefinition } from "@openrin/plugin-kernel/server";

const slackProvider: NotificationProviderDefinition = {
  id: "chat-slack",
  name: "Slack Incoming Webhook",
  category: "chat",
  supportsSubject: false,
  supportsHtml: false,
  configSchema: [
    { key: "webhookUrl", label: "Incoming Webhook URL", type: "secret", required: true },
  ],
  async send(ctx) {
    const url = String(ctx.channelConfig.webhookUrl ?? "").trim();
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: `${ctx.rendered.subject}\n${ctx.rendered.text}` }),
    });
    return res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status, error: `HTTP ${res.status}` };
  },
};

export default defineServerPlugin({
  id: "notify-slack",
  inject: { required: ["notifier"] },
  apply(ctx) {
    const disposer = ctx.require("notifier").registerProvider?.(slackProvider);
    if (disposer) ctx.onDispose(disposer);
  },
});
```

## Source Layout

```text
packages/plugin-notifications/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                       # Registers providers, events, routes, queue tasks & webhook section
    ├── admin.ts                        # Registers /notifications route and nav item
    ├── migrations.ts                   # 0001_init_notifications.sql (notification_channels)
    ├── providers/
    │   ├── webhook.ts                  # Webhook + HMAC-SHA256 provider
    │   ├── resend.ts                   # Resend email provider
    │   └── cloudflare-email.ts         # Cloudflare send_email binding / REST fallback provider
    ├── server/
    │   ├── dispatcher.ts               # Matching (incl. optInOnly), >5 channel queue fan-out, batch status updates
    │   ├── events.ts                   # Built-in test.ping event definition
    │   ├── recipient-dispatch.ts       # Direct audience="recipient" email delivery & admin deduplication
    │   ├── routes.ts                   # /v1/admin/notifications REST API
    │   ├── site-meta.ts                # Site name, locale, timezone, and origin resolution
    │   ├── templates.ts                # Template variable interpolation & HTML/text/JSON rendering
    │   └── webhook.ts                  # Legacy webhook.config dispatcher
    └── admin/
        ├── api.ts
        ├── ChannelDriverFields.vue
        ├── ChannelEditorDialog.vue
        ├── NotificationsPage.vue
        ├── notifications.less
        └── use-channel-editor.ts
```
