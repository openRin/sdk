import type { NotificationProviderDefinition } from "@openrin/plugin-kernel/server";
import {
  RESERVED_WEBHOOK_HEADERS,
  sendWebhookRequest,
  validateWebhookUrl,
} from "../server/webhook.ts";

export const webhookProvider: NotificationProviderDefinition = {
  id: "webhook",
  name: "Webhook",
  description: "Send HTTP POST JSON payloads with optional HMAC-SHA256 signatures",
  category: "webhook",
  i18n: {
    "zh-CN": {
      name: "Webhook",
      description: "向指定 HTTP 端点发送带可选 HMAC-SHA256 签名的 JSON 回调",
    },
    "zh-TW": {
      name: "Webhook",
      description: "向指定 HTTP 端點發送含選用 HMAC-SHA256 簽章的 JSON 回呼",
    },
    ja: { name: "Webhook", description: "任意の HMAC-SHA256 署名付き HTTP POST JSON 通知を送信" },
  },
  supportsSubject: false,
  supportsHtml: false,
  configSchema: [
    {
      key: "url",
      label: "Webhook URL",
      type: "url",
      required: true,
      placeholder: "https://example.com/hooks/rin",
      i18n: {
        "zh-CN": { label: "Webhook 地址" },
        "zh-TW": { label: "Webhook 位址" },
        ja: { label: "Webhook URL" },
      },
    },
    {
      key: "secret",
      label: "Signing Secret",
      type: "secret",
      placeholder: "Optional HMAC-SHA256 secret",
      i18n: {
        "zh-CN": { label: "签名密钥（Secret）", placeholder: "可选 HMAC-SHA256 签名密钥" },
        "zh-TW": { label: "簽章金鑰（Secret）", placeholder: "選用 HMAC-SHA256 簽章金鑰" },
        ja: { label: "署名シークレット", placeholder: "任意の HMAC-SHA256 署名シークレット" },
      },
    },
    {
      key: "headersJson",
      label: "Custom Headers (JSON)",
      type: "textarea",
      placeholder: '{"Authorization": "Bearer ..."}',
      i18n: {
        "zh-CN": { label: "自定义请求头（JSON）" },
        "zh-TW": { label: "自訂請求標頭（JSON）" },
        ja: { label: "カスタムヘッダー（JSON）" },
      },
    },
  ],
  async send(ctx) {
    const urlCheck = validateWebhookUrl(String(ctx.channelConfig.url ?? ""));
    if (!urlCheck.ok) {
      return { ok: false, error: urlCheck.error };
    }

    const body =
      ctx.rendered.jsonBody && ctx.rendered.jsonBody.trim().length > 0
        ? ctx.rendered.jsonBody
        : JSON.stringify({
            event: ctx.event,
            timestamp: new Date().toISOString(),
            siteName: ctx.siteName,
            siteOrigin: ctx.siteOrigin,
            payload: ctx.payload,
          });

    const extraHeaders: Record<string, string> = {};
    const rawHeaders = String(ctx.channelConfig.headersJson ?? "").trim();
    if (rawHeaders) {
      try {
        const extra = JSON.parse(rawHeaders) as unknown;
        if (extra && typeof extra === "object" && !Array.isArray(extra)) {
          for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
            const name = k.trim();
            if (
              typeof v === "string" &&
              name &&
              !RESERVED_WEBHOOK_HEADERS.has(name.toLowerCase())
            ) {
              extraHeaders[name] = v;
            }
          }
        }
      } catch {
        return { ok: false, error: "Invalid custom headers JSON" };
      }
    }

    const secret = String(ctx.channelConfig.secret ?? "").trim();
    return sendWebhookRequest({
      url: urlCheck.url,
      event: ctx.event,
      body,
      ...(secret ? { secret } : {}),
      extraHeaders,
      timeoutMs: 8000,
      includeErrorBody: true,
    });
  },
};
