# Notifications

`@openrin/plugin-notifications` (plugin ID: `notifications`, optional / default on) is OpenRin's unified asynchronous notification hub with built-in Webhook, Resend, and Cloudflare Email Sending providers, templating, Queue fan-out, and third-party provider extensibility.


## Screenshots

![Notifications center with built-in providers and delivery channels](/screenshots/plugin-notifications-admin.webp)

## Quick Start: Register an Event & Notify

Add `"notifier"` to `serverCapabilities.services` in `rin.plugin.json`, then register your event and call `notify` from `server.ts`:

```ts
ctx.inject(["notifier"], (nCtx) => {
  const notifier = nCtx.require("notifier");
  const disposer = notifier.registerEvent?.({
    id: "incident.created",
    name: "Incident Created",
    i18n: { "zh-CN": { name: "新建故障告警", description: "当服务监测触发故障时发送通知" } },
    variables: ["siteName", "service", "severity", "url"],
    samplePayload: { service: "API Gateway", severity: "critical" },
    defaultTemplate: {
      subject: "[{{siteName}}] Incident: {{service}}",
      body: "Service {{service}} reported {{severity}}.\nTime: {{timestamp}}",
    },
    defaultTemplates: {
      "zh-CN": {
        subject: "[{{siteName}}] 服务故障告警：{{service}}",
        body: "服务 {{service}} 上报了 {{severity}}。\n时间：{{timestamp}}",
      },
    },
  });
  if (disposer) nCtx.onDispose(disposer);
});

// Trigger asynchronously from any route or job:
// await ctx.service("notifier")?.notify("incident.created", { service: "API", severity: "critical" });
```

> [!NOTE]
> Declaring `"services": ["notifier"]` ensures AOT dispatch mounts your plugin both for `/api/v1/admin/notifications` and inside `API_QUEUE_PLUGIN_IDS` so Queue workers have custom event templates and providers registered during `notifications:dispatch`.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `notifications` |
| **Package** | `@openrin/plugin-notifications` |
| **Lock Status** | Optional (`"locked": false`, `"defaultEnabled": true`) |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts`, `migrations`: `./src/migrations.ts` |
| **Routes / Events** | `/v1/admin/notifications`, `admin:settings-sections` (legacy `webhook` section) |
| **Capabilities & Injects** | `services: ["queue", "notifier"]`; required `router`, `notifier`; optional `queue` |
| **Owned Tables** | `["notification_channels"]` |

## Built-in Delivery Providers

| Provider ID | Category | Config Schema Fields | Behavior |
| :--- | :--- | :--- | :--- |
| `webhook` | `webhook` | `url` (required), `secret` (secret), `headersJson` | HTTP POST JSON (8s timeout) with `X-Rin-Event`; adds `X-Rin-Signature: sha256=<hmac>` when `secret` is set |
| `email-resend` | `email` | `apiKey` (secret, required), `from` (required), `to` (`stringArray`), `replyTo` | Resend HTTP API (HTML + plaintext); supports `recipientOverride` and `Idempotency-Key` deduplication |
| `email-cloudflare` | `email` | `from` (required), `fromName`, `to` (`stringArray`), `replyTo`, `accountId`, `apiToken` (secret) | Auto-discovers native Worker `send_email` bindings (`EMAIL`/`SEND_EMAIL`/`CF_EMAIL`/`RIN_EMAIL` or any custom name, excluding Queues); falls back to REST API with diagnostic codes (e.g. `[E_RECIPIENT_PLAN_RESTRICTED]`); both modes support `recipientOverride` |

<details>
<summary>Cloudflare native <code>send_email</code> binding example (<code>wrangler.jsonc</code>)</summary>

No `accountId` or `apiToken` required — attach a **Send email** binding in Cloudflare Workers Dashboard (any binding name works) or declare it in `wrangler.jsonc`:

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

</details>

## Timezone, Templates & Delivery Rules

The built-in `test.ping` event includes 4-locale default templates (`siteName`, `title`, `content`, `url`, `timestamp`, `timestampIso`).

### Timezone & Template Rendering

- **Timezone formatting**: reads `i18n.config` (`defaultLocale` and optional `timezone`), falling back by locale (`zh-CN → Asia/Shanghai`, `ja → Asia/Tokyo`, `en → UTC`) to format `{{timestamp}}` as `YYYY-MM-DD HH:mm:ss (UTC±H)`.
- **ISO timestamps & origin fallback**: keeps `{{timestampIso}}` (and default webhook JSON `timestamp`) in ISO-8601; callers and `/channels/:id/test` may pass `siteOrigin` when `env.SITE_ORIGIN` is unset.
- **Safe linkification**: HTML email bodies HTML-escape content and auto-linkify `http(s)://` URLs; plaintext bodies stay untouched.
- **Template resolution priority (1 → 5)**:
  1. Per-event channel override
  2. Channel default override
  3. Event `defaultTemplates[locale]`
  4. Event `defaultTemplate`
  5. Localized generic fallback

### Subscriptions & Direct Recipient Delivery (`audience: "recipient"`)

- **`optInOnly: true` events** (e.g. `entry.published`): never match `"*"` wildcard channels and require explicit subscription.
- **Recipient routing order (1 → 3)** (for `audience: "recipient"` or payloads with `recipientEmail`, reusing email channels via `recipientOverride` without broadcasting to admins/webhooks/legacy webhooks):
  1. Email channels explicitly subscribing to the event or defining a custom template for it
  2. Dedicated visitor-only channels (`events: []`) or non-`email-cloudflare` providers (e.g. `email-resend`)
  3. Remaining enabled email channels
- **Fallback, idempotency & deduplication**:
  - Automatically falls back to the next enabled email channel on non-explicit channel failures or Cloudflare recipient limits (`E_RECIPIENT_PLAN_RESTRICTED` / `E_RECIPIENT_NOT_ALLOWED`).
  - Forwards `idempotencyKey` (as Resend `Idempotency-Key`) and supports `dedupeAgainstAdminChannel: true` to skip addresses already on enabled admin email channels.
  - Individual visitor email failures never throw and never overwrite the channel's `last_status`.

## Admin UI (`/admin/notifications`)

Mounted in nav section `system` (`order: 25`), giving admins:

- **Channel cards & quick toggles**: inspect delivery status, last result, and enable/disable inline.
- **Schema-driven editor**: generates add/edit dialogs directly from each provider's `configSchema` (secrets masked and preserved when blank).
- **Event subscription checklist**: excludes `audience: "recipient"` events and badges `optInOnly` events as Opt-in.
- **Template preview & live test**: customize per-event templates on email channels (both admin and recipient events) and run live test sends (even on disabled channels).

## Register a Custom Delivery Provider (e.g., Slack)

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

## Reference: Queue Fan-Out, REST API, Schema & Source Layout

<details>
<summary>Expand queue fan-out internals</summary>

- **`notifications:dispatch`** (plus legacy alias `webhook`): queries enabled matching channels; when more than `5` channels match and `TASK_QUEUE` is bound, fans out via `sendBatch` to `notifications:send-channel`; otherwise dispatches in parallel and batch-updates `last_status`, `last_error`, and `last_sent_at`.
- **`notifications:send-channel`**: delivers to a single `channelId`.
- **Legacy webhook fallback**: falls back to `SETTING_KEYS.WEBHOOK_CONFIG` when no enabled `webhook` channel exists.

</details>

<details>
<summary>Expand server REST API routes (<code>/api/v1/admin/notifications</code>)</summary>

All routes enforce `requirePermission("site:manage")` and `cacheScopeMiddleware("none")`:

| Method & Path | Description |
| :--- | :--- |
| `GET /api/v1/admin/notifications/meta` | Lists registered `providers` (including `configSchema` and live `runtimeStatus`) and `events` (including `optInOnly`, `audience`, `defaultTemplate`, `defaultTemplates`) |
| `GET /api/v1/admin/notifications/channels` | Lists channels with `secret` fields masked and indicated via `setSecrets` |
| `POST /api/v1/admin/notifications/channels` | Creates a notification channel |
| `PUT /api/v1/admin/notifications/channels/:id` | Updates a channel (blank `secret` fields preserve previously saved secrets) |
| `PATCH /api/v1/admin/notifications/channels/:id/toggle` | Toggles `enabled` on/off |
| `DELETE /api/v1/admin/notifications/channels/:id` | Deletes a channel |
| `POST /api/v1/admin/notifications/channels/:id/test` | Sends a live test using the event's `samplePayload` (works even if channel is disabled) |

</details>

<details>
<summary>Expand database schema (<code>0001_init_notifications.sql</code>)</summary>

- **`notification_channels`**: `id`, `name`, `provider_id`, `enabled`, `events_json` (default `'["*"]'`), `config_json`, `templates_json`, `last_status`, `last_error`, `last_sent_at`, `created_at`, `updated_at`, indexed on `provider_id` and `enabled`.

</details>

<details>
<summary>Expand source layout</summary>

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

</details>
