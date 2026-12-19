import type { NotificationProviderDefinition } from "@openrin/plugin-kernel/server";
import { isBlockedRemoteHost, readResponseBytesLimited } from "@openrin/server/utils";

const MAX_WEBHOOK_ERROR_BYTES = 16 * 1024;
const textDecoder = new TextDecoder();

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signHmacSha256(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return bytesToHex(new Uint8Array(sig));
}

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
    const rawUrl = String(ctx.channelConfig.url ?? "").trim();
    if (!rawUrl) {
      return { ok: false, error: "Webhook URL is required" };
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, error: "Webhook URL must use http or https" };
      }
      if (parsed.username || parsed.password) {
        return { ok: false, error: "Webhook URL must not contain credentials" };
      }
      if (isBlockedRemoteHost(parsed.hostname)) {
        return { ok: false, error: `Blocked webhook host: ${parsed.hostname}` };
      }
    } catch {
      return { ok: false, error: "Invalid Webhook URL" };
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

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Rin-Event": ctx.event,
      "User-Agent": "Rin-Webhook/1.0",
    };

    const rawHeaders = String(ctx.channelConfig.headersJson ?? "").trim();
    if (rawHeaders) {
      try {
        const extra = JSON.parse(rawHeaders) as unknown;
        if (extra && typeof extra === "object" && !Array.isArray(extra)) {
          for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
            if (typeof v === "string" && k.trim()) {
              headers[k.trim()] = v;
            }
          }
        }
      } catch {
        return { ok: false, error: "Invalid custom headers JSON" };
      }
    }

    const secret = String(ctx.channelConfig.secret ?? "").trim();
    if (secret) {
      const signature = await signHmacSha256(secret, body);
      headers["X-Rin-Signature"] = `sha256=${signature}`;
    }

    try {
      const response = await fetch(parsed.toString(), {
        method: "POST",
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      const ok = response.ok;
      const status = response.status;
      if (ok) {
        await response.body?.cancel().catch(() => {});
        return { ok: true, status };
      }
      const errBytes = await readResponseBytesLimited(response, MAX_WEBHOOK_ERROR_BYTES);
      const errText = errBytes ? textDecoder.decode(errBytes).slice(0, 300) : "";
      return { ok: false, status, error: errText || `HTTP ${status}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Webhook request failed" };
    }
  },
};
