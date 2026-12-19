# 通知中心

`@openrin/plugin-notifications`（插件 ID：`notifications`）是 OpenRin 的统一异步通知分发中心。它内置 Webhook、Resend 邮件与 Cloudflare Email Sending 三个投递渠道，支持模板渲染、基于 Cloudflare Queue 的异步消费与自动扇出（Fan-out），并允许任何插件注册自定义通知事件与第三方投递渠道（如 Telegram、Discord、Slack、飞书等）。

## 用途与启用时机

- **何时启用**：当业务事件（新评论、新告警、表单提交、账号审核等）需要通过邮件、Webhook 或聊天机器人通知管理员或团队成员时启用。
- **锁定状态**：可选插件（`"locked": false`，`"defaultEnabled": true`）；禁用后可随时重新启用或彻底清理 `notification_channels` 表。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `notifications` |
| **Package** | `@openrin/plugin-notifications` |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts`，`migrations`: `./src/migrations.ts` |
| **声明路由（`serverCapabilities.routes`）** | `/v1/admin/notifications` |
| **订阅事件（`serverCapabilities.events`）** | `admin:settings-sections`（兼容旧版 `webhook` 设置段） |
| **能力服务（`serverCapabilities.services`）** | `["queue", "notifier"]` |
| **注入依赖（`inject`）** | 必选：`router`、`notifier`；可选：`queue` |
| **声明表（`ownedTables`）** | `["notification_channels"]` |

### 内置通知渠道（Providers）

| Provider ID | 类别 | 配置字段（Schema） | 说明 |
| :--- | :--- | :--- | :--- |
| `webhook` | `webhook` | `url`（必填）、`secret`（secret）、`headersJson` | 发送 HTTP POST JSON（超时 8 秒），附带 `X-Rin-Event`；配置 `secret` 时附加 `X-Rin-Signature: sha256=<hmac>` |
| `email-resend` | `email` | `apiKey`（secret，必填）、`from`（必填）、`to`（多邮箱）、`replyTo` | 调用 Resend HTTP API 发送 HTML + 纯文本邮件；支持 `recipientOverride` 单收件人直发与 `Idempotency-Key` 幂等去重请求头 |
| `email-cloudflare` | `email` | `from`（必填）、`fromName`、`to`（多邮箱）、`replyTo`、`accountId`、`apiToken`（secret） | 自动发现 Worker 原生 `send_email` 绑定（`resolveEmailBinding`：优先匹配 `EMAIL`、`SEND_EMAIL`、`CF_EMAIL`、`RIN_EMAIL`，并支持任意自定义绑定名，自动排除 Queue 等其他绑定）；未绑定时自动回退至 Cloudflare Email Sending REST API；失败时透传错误码（如 `[E_RECIPIENT_PLAN_RESTRICTED]`）；两种模式均支持 `recipientOverride` 单收件人直发 |

#### Cloudflare 原生 `send_email` 绑定配置示例

若希望通过 Workers 原生绑定发送邮件（免填 `accountId` 与 `apiToken`），可在 Cloudflare Dashboard 中为 Worker 添加 **Send email** 绑定（任意绑定名均可自动发现），或在 `wrangler.jsonc` 中声明（`resolveEmailBinding` 优先识别 `EMAIL`、`SEND_EMAIL`、`CF_EMAIL`、`RIN_EMAIL`，随后按结构特征扫描其余绑定并排除 Queue）：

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

### 内置事件与队列任务

- **内置事件**：`test.ping`（测试通知，内置 `zh-CN` / `zh-TW` / `ja` / `en` 多语言默认模板，变量 `siteName`、`title`、`content`、`url`、`timestamp`、`timestampIso`）。
- **时区、站点源地址与模板渲染**：投递时会自动读取站点的 `i18n.config`（默认语言与可选 `timezone`），按站点时区（未指定时自动按默认语言回退，如 `zh-CN → Asia/Shanghai`、`ja → Asia/Tokyo`、`en → UTC`）将 `{{timestamp}}` 格式化为 `YYYY-MM-DD HH:mm:ss (UTC±H)`；同时保留 `{{timestampIso}}`（及 Webhook 默认 JSON 载荷中的 `timestamp`）为标准 ISO-8601。调用方及 `/channels/:id/test` 可在未配置 `env.SITE_ORIGIN` 时传入 `siteOrigin` 兜底；HTML 邮件正文会在安全转义后自动将 `http(s)://` 链接转换为可点击的 `<a>` 标签，同时保持纯文本正文原样。模板按「渠道单事件自定义 > 渠道全局默认模板 > 事件 `defaultTemplates[locale]` > 事件 `defaultTemplate` > 多语言通用模板」顺序解析。
- **事件订阅规则与直发收件人邮件**：
  - `optInOnly: true` 的事件（例如文章发布 `entry.published`）不会被 `"*"` 通配符渠道匹配，必须由渠道显式勾选订阅。
  - `audience: "recipient"` 的事件（或载荷包含 `recipientEmail` 的事件，例如评论回复/过审读者邮件）自动复用已启用的邮件渠道，通过 `recipientOverride` 仅发送给该单个读者邮箱（不广播给管理员邮箱、Webhook 渠道或旧版 Webhook）。候选排序优先选择：（1）显式订阅该事件或配置了该事件自定义模板的邮件渠道；（2）专用读者渠道（`events: []`）或非 `email-cloudflare` 渠道（如 `email-resend`）；（3）其余已启用邮件渠道。若候选渠道失败且属于非显式指定渠道，或 Cloudflare 返回收件人限制错误（`E_RECIPIENT_PLAN_RESTRICTED` / `E_RECIPIENT_NOT_ALLOWED`），会自动回退尝试下一个已启用的邮件渠道。支持 `idempotencyKey`（透传至 Resend `Idempotency-Key`）与 `dedupeAgainstAdminChannel: true`（自动跳过与管理员邮件渠道 `to` 重复的邮箱，避免重复提醒）。单个读者邮箱投递失败不会抛出异常，也不会覆盖渠道的 `last_status`。
- **队列任务**：
  - `notifications:dispatch`（以及兼容旧任务名 `webhook`）：加载所有启用的匹配渠道；当匹配渠道数超过 `5` 且存在 `TASK_QUEUE` 绑定时，自动通过 `sendBatch` 扇出为逐条 `notifications:send-channel` 任务，否则并发投递并批量回写每个渠道的 `last_status`、`last_error`、`last_sent_at`。
  - `notifications:send-channel`：按 `channelId` 执行单渠道投递。
  - 若尚无启用的 `webhook` 渠道但配置了旧版 `SETTING_KEYS.WEBHOOK_CONFIG`，会自动兼容派发旧 Webhook。

### 服务端 API 路由（`/api/v1/admin/notifications`）

所有接口均要求 `requirePermission("site:manage")` 与 `cacheScopeMiddleware("none")`：

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /api/v1/admin/notifications/meta` | 返回所有已注册的 `providers`（含 `configSchema` 与实时 `runtimeStatus`）及已注册 `events`（含 `optInOnly`、`audience`、按站点语言解析的 `defaultTemplate` 与各语言 `defaultTemplates`） |
| `GET /api/v1/admin/notifications/channels` | 列出所有通知渠道（`secret` 类型字段自动脱敏，以 `setSecrets` 标记已配置的密钥键名） |
| `POST /api/v1/admin/notifications/channels` | 新建通知渠道 |
| `PUT /api/v1/admin/notifications/channels/:id` | 更新渠道配置（留空的 `secret` 字段自动保留原值） |
| `PATCH /api/v1/admin/notifications/channels/:id/toggle` | 快速启停渠道 |
| `DELETE /api/v1/admin/notifications/channels/:id` | 删除渠道 |
| `POST /api/v1/admin/notifications/channels/:id/test` | 使用目标事件的 `samplePayload` 立即测试投递（允许测试已禁用渠道） |

## 数据库表与迁移

迁移文件 `src/migrations.ts`（`0001_init_notifications.sql`）创建单表：

- **`notification_channels`**：`id`, `name`, `provider_id`, `enabled`, `events_json`（默认 `'["*"]'`）, `config_json`, `templates_json`, `last_status`, `last_error`, `last_sent_at`, `created_at`, `updated_at`，以及 `provider_id`、`enabled` 两个索引。

## 后台界面、路由与导航贡献

- **路由 & 导航**：注册 `/admin/notifications`（完整地址 `https://blog.example.com/admin/notifications`，路由名 `notifications`，导航分组 `system`，`order: 25`），提供渠道卡片列表、基于 Provider `configSchema` 动态生成的配置表单对话框（`ChannelEditorDialog.vue` / `ChannelDriverFields.vue`）、事件订阅多选（自动排除 `audience: "recipient"` 事件并标注 `optInOnly`「需手动勾选」徽章）、邮件渠道按事件预览与自定义模板（同时包含管理员事件与读者邮件事件），以及一键测试发送。

## 其他插件如何扩展或集成

### 1. 注册自定义业务事件并触发通知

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

    // 在业务逻辑中异步触发通知：
    // await ctx.service("notifier")?.notify("incident.created", { service: "API", severity: "critical" });
  },
});
```

> 在你的插件 `rin.plugin.json` 中将 `"notifier"` 加入 `serverCapabilities.services`，AOT 调度器不仅会在 `/api/v1/admin/notifications` 路由下激活该插件，也会将其自动纳入 `API_QUEUE_PLUGIN_IDS`，确保 Queue Worker 消费 `notifications:dispatch` 时能正确加载自定义事件模板、变量提取函数与第三方投递渠道。

### 2. 注册第三方通知渠道（例如 Telegram / Slack）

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

## 源码目录结构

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
