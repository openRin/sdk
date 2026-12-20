# 通知中心

`@openrin/plugin-notifications`（插件 ID：`notifications`，可选、默认启用）是 OpenRin 的统一异步通知分发中心，内置 Webhook、Resend 与 Cloudflare Email Sending 渠道，支持模板渲染、Queue 扇出与第三方渠道扩展。


## 界面预览

![通知中心：可用服务商与通知渠道配置](/screenshots/plugin-notifications-admin.webp)

## 快速上手：注册事件并触发通知

在插件的 `rin.plugin.json` 中将 `"notifier"` 加入 `serverCapabilities.services`，然后在 `server.ts` 中注册事件并调用 `notify`：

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

// 任意路由或后台任务中异步触发：
// await ctx.service("notifier")?.notify("incident.created", { service: "API", severity: "critical" });
```

> [!NOTE]
> 声明 `"services": ["notifier"]` 后，AOT 调度器会在 `/api/v1/admin/notifications` 和 `API_QUEUE_PLUGIN_IDS` 中自动激活你的插件，确保 Queue Worker 消费 `notifications:dispatch` 时能读取自定义事件模板与第三方渠道。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `notifications` |
| **Package** | `@openrin/plugin-notifications` |
| **锁定状态** | 可选（`"locked": false`，`"defaultEnabled": true`） |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts`，`migrations`: `./src/migrations.ts` |
| **声明路由 / 事件** | `/v1/admin/notifications`、`admin:settings-sections`（兼容旧版 `webhook` 设置段） |
| **能力与注入依赖** | `services: ["queue", "notifier"]`；必选 `router`、`notifier`，可选 `queue` |
| **声明表（`ownedTables`）** | `["notification_channels"]` |

## 内置通知渠道（Providers）

| Provider ID | 类别 | 配置字段（Schema） | 说明 |
| :--- | :--- | :--- | :--- |
| `webhook` | `webhook` | `url`（必填）、`secret`（secret）、`headersJson` | HTTP POST JSON（超时 8 秒），附带 `X-Rin-Event`；配置 `secret` 时附加 `X-Rin-Signature: sha256=<hmac>` |
| `email-resend` | `email` | `apiKey`（secret，必填）、`from`（必填）、`to`（多邮箱）、`replyTo` | Resend HTTP API 发送 HTML + 纯文本邮件；支持 `recipientOverride` 单收件人直发与 `Idempotency-Key` 幂等去重 |
| `email-cloudflare` | `email` | `from`（必填）、`fromName`、`to`（多邮箱）、`replyTo`、`accountId`、`apiToken`（secret） | 优先自动发现 Worker 原生 `send_email` 绑定（`EMAIL`/`SEND_EMAIL`/`CF_EMAIL`/`RIN_EMAIL` 及任意自定义绑定名，排除 Queue 等）；未绑定时回退至 REST API，透传错误码（如 `[E_RECIPIENT_PLAN_RESTRICTED]`），两种模式均支持 `recipientOverride` |

<details>
<summary>Cloudflare 原生 <code>send_email</code> 绑定配置示例（<code>wrangler.jsonc</code>）</summary>

免填 `accountId` 与 `apiToken`，可在 Cloudflare Dashboard 添加 **Send email** 绑定（任意绑定名均可自动发现），或在 `wrangler.jsonc` 中声明：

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

## 时区、模板与订阅投递规则

内置事件 `test.ping` 提供四语种默认模板（变量：`siteName`、`title`、`content`、`url`、`timestamp`、`timestampIso`）。

### 时区与模板渲染规则

- **时区格式化**：读取站点 `i18n.config`（默认语言与可选 `timezone`），未指定时按语言回退（`zh-CN → Asia/Shanghai`、`ja → Asia/Tokyo`、`en → UTC`），将 `{{timestamp}}` 格式化为 `YYYY-MM-DD HH:mm:ss (UTC±H)`。
- **ISO 时间与站点源地址**：`{{timestampIso}}`（及 Webhook 默认 JSON 载荷中的 `timestamp`）保持标准 ISO-8601；调用方及 `/channels/:id/test` 可在未配置 `env.SITE_ORIGIN` 时传入 `siteOrigin` 兜底。
- **安全自动链接**：HTML 邮件正文经安全转义后自动将 `http(s)://` 转为可点击 `<a>` 标签，纯文本正文保持原样。
- **模板解析优先级（1 → 5）**：
  1. 渠道单事件自定义模板
  2. 渠道全局默认模板
  3. 事件 `defaultTemplates[locale]`
  4. 事件 `defaultTemplate`
  5. 多语言通用模板

### 订阅与单收件人（`audience: "recipient"`）投递规则

- **`optInOnly: true` 事件**（如文章发布 `entry.published`）：不会被 `"*"` 通配符渠道匹配，必须由渠道显式勾选订阅。
- **单收件人路由优先级（1 → 3）**（`audience: "recipient"` 或载荷含 `recipientEmail`，自动复用邮件渠道并仅通过 `recipientOverride` 发给该读者，不广播给管理员/Webhook/旧 Webhook）：
  1. 显式订阅该事件或配置了该事件自定义模板的邮件渠道
  2. 专用读者渠道（`events: []`）或非 `email-cloudflare` 渠道（如 `email-resend`）
  3. 其余已启用邮件渠道
- **回退、幂等与去重**：
  - 若非显式指定渠道投递失败，或 Cloudflare 返回收件人限制错误（`E_RECIPIENT_PLAN_RESTRICTED` / `E_RECIPIENT_NOT_ALLOWED`），自动回退至下一个已启用邮件渠道。
  - 支持 `idempotencyKey`（透传为 Resend `Idempotency-Key`）与 `dedupeAgainstAdminChannel: true`（跳过与管理员邮件渠道 `to` 重复的邮箱）。
  - 单个读者邮件失败不会抛出异常，也不会覆盖渠道的 `last_status`。

## 后台管理界面（`/admin/notifications`）

注册至导航分组 `system`（`order: 25`），面向管理员提供以下能力：

- **渠道卡片列表与启停**：直观查看各渠道状态、最近投递结果与快速启停开关。
- **Schema 动态表单**：根据 Provider 的 `configSchema` 自动生成新增/编辑弹窗（密钥自动脱敏且留空保留原值）。
- **事件订阅管理**：多选订阅通知事件，自动排除 `audience: "recipient"` 事件，并对 `optInOnly` 事件标注「需手动勾选」徽章。
- **模板预览与测试发送**：邮件渠道支持按事件预览与自定义模板（覆盖管理员事件与读者邮件事件），支持一键测试发送（允许测试已禁用渠道）。

## 注册第三方通知渠道（例如 Slack）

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

## 参考：队列扇出、REST API、表结构与源码目录

<details>
<summary>展开队列扇出内部机制</summary>

- **`notifications:dispatch`**（兼容旧任务名 `webhook`）：加载全部启用的匹配渠道；当匹配渠道数超过 `5` 且存在 `TASK_QUEUE` 绑定时，自动通过 `sendBatch` 扇出为逐条 `notifications:send-channel` 任务，否则并发投递并批量回写每个渠道的 `last_status`、`last_error`、`last_sent_at`。
- **`notifications:send-channel`**：按 `channelId` 执行单渠道投递。
- **旧版 Webhook 兼容**：尚无启用的 `webhook` 渠道但配置了 `SETTING_KEYS.WEBHOOK_CONFIG` 时，自动派发旧 Webhook。

</details>

<details>
<summary>展开服务端 REST API 路由表（<code>/api/v1/admin/notifications</code>）</summary>

所有接口均要求 `requirePermission("site:manage")` 与 `cacheScopeMiddleware("none")`：

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /api/v1/admin/notifications/meta` | 返回所有已注册 `providers`（含 `configSchema` 与实时 `runtimeStatus`）及 `events`（含 `optInOnly`、`audience`、`defaultTemplate`、`defaultTemplates`） |
| `GET /api/v1/admin/notifications/channels` | 列出所有通知渠道（`secret` 字段脱敏，以 `setSecrets` 标记已配置密钥键名） |
| `POST /api/v1/admin/notifications/channels` | 新建通知渠道 |
| `PUT /api/v1/admin/notifications/channels/:id` | 更新渠道配置（留空 `secret` 字段自动保留原值） |
| `PATCH /api/v1/admin/notifications/channels/:id/toggle` | 快速启停渠道 |
| `DELETE /api/v1/admin/notifications/channels/:id` | 删除渠道 |
| `POST /api/v1/admin/notifications/channels/:id/test` | 使用目标事件的 `samplePayload` 立即测试投递（允许测试已禁用渠道） |

</details>

<details>
<summary>展开数据库表结构（<code>0001_init_notifications.sql</code>）</summary>

- **`notification_channels`**：`id`, `name`, `provider_id`, `enabled`, `events_json`（默认 `'["*"]'`）, `config_json`, `templates_json`, `last_status`, `last_error`, `last_sent_at`, `created_at`, `updated_at`，以及 `provider_id`、`enabled` 两个索引。

</details>

<details>
<summary>展开源码目录结构</summary>

```text
packages/plugin-notifications/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                       # 注册内置 Providers/Events、路由、Queue 任务与兼容设置段
    ├── admin.ts                        # 注册 /notifications 后台页面与导航项
    ├── migrations.ts                   # 0001_init_notifications.sql（notification_channels）
    ├── providers/
    │   ├── webhook.ts                  # Webhook + HMAC-SHA256 签名渠道
    │   ├── resend.ts                   # Resend 邮件渠道
    │   └── cloudflare-email.ts         # Cloudflare send_email 绑定 / REST 回退渠道
    ├── server/
    │   ├── dispatcher.ts               # 渠道匹配（含 optInOnly）、扇出（>5 渠道）与投递状态批写
    │   ├── events.ts                   # 内置 test.ping 事件定义
    │   ├── recipient-dispatch.ts       # audience="recipient" 单收件人邮件直发与管理员去重
    │   ├── routes.ts                   # /v1/admin/notifications REST API
    │   ├── site-meta.ts                # 站点名称、语言、时区与源地址读取
    │   ├── templates.ts                # 模板变量替换与 HTML/纯文本/JSON 渲染
    │   └── webhook.ts                  # 旧版 webhook.config 兼容派发器
    └── admin/
        ├── api.ts
        ├── ChannelDriverFields.vue
        ├── ChannelEditorDialog.vue
        ├── NotificationsPage.vue
        ├── notifications.less
        └── use-channel-editor.ts
```

</details>
