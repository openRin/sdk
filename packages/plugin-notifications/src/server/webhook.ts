import { isBlockedRemoteHost, readResponseBytesLimited } from "@openrin/server/utils";

const MAX_WEBHOOK_ERROR_BYTES = 16 * 1024;
export const RESERVED_WEBHOOK_HEADERS = new Set([
  "content-type",
  "x-rin-event",
  "user-agent",
  "x-rin-signature",
]);
const textDecoder = new TextDecoder();

export interface WebhookConfig {
  url: string;
  secret?: string;
}

export interface WebhookDispatchResult {
  ok: boolean;
  status?: number;
}

export interface WebhookSendResult {
  ok: boolean;
  status?: number;
  error?: string;
}

export interface WebhookRequestOptions {
  url: string | URL;
  event: string;
  body: string;
  secret?: string;
  extraHeaders?: Record<string, string>;
  timeoutMs?: number;
  includeErrorBody?: boolean;
}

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

export function validateWebhookUrl(
  rawUrl: string,
): { ok: true; url: URL } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "Webhook URL is required" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid Webhook URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Webhook URL must use http or https" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Webhook URL must not contain credentials" };
  }
  if (isBlockedRemoteHost(parsed.hostname)) {
    return { ok: false, error: "Webhook URL host is not allowed" };
  }
  return { ok: true, url: parsed };
}

export async function sendWebhookRequest(
  options: WebhookRequestOptions,
): Promise<WebhookSendResult> {
  const urlCheck = validateWebhookUrl(
    typeof options.url === "string" ? options.url : options.url.href,
  );
  if (!urlCheck.ok) {
    return { ok: false, error: urlCheck.error };
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Rin-Event": options.event,
    "User-Agent": "Rin-Webhook/1.0",
  };
  if (options.extraHeaders) {
    for (const [key, value] of Object.entries(options.extraHeaders)) {
      const trimmedKey = key.trim();
      if (!trimmedKey || RESERVED_WEBHOOK_HEADERS.has(trimmedKey.toLowerCase())) {
        continue;
      }
      headers[trimmedKey] = value;
    }
  }

  const secret = options.secret?.trim();
  if (secret) {
    const signature = await signHmacSha256(secret, options.body);
    headers["X-Rin-Signature"] = `sha256=${signature}`;
  }

  try {
    const response = await fetch(urlCheck.url.toString(), {
      method: "POST",
      headers,
      body: options.body,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      return {
        ok: false,
        status: response.status,
        error: `Webhook redirect rejected (HTTP ${response.status})`,
      };
    }
    const ok = response.ok;
    const status = response.status;
    if (ok || !options.includeErrorBody) {
      await response.body?.cancel().catch(() => {});
      return { ok, status };
    }
    const errBytes = await readResponseBytesLimited(response, MAX_WEBHOOK_ERROR_BYTES);
    const errText = errBytes ? textDecoder.decode(errBytes).slice(0, 300) : "";
    return { ok: false, status, error: errText || `HTTP ${status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Webhook request failed" };
  }
}

export async function dispatchWebhook(
  config: WebhookConfig,
  event: string,
  payload: Record<string, unknown>,
): Promise<WebhookDispatchResult> {
  const result = await sendWebhookRequest({
    url: config.url ?? "",
    event,
    body: JSON.stringify({
      event,
      timestamp: new Date().toISOString(),
      payload,
    }),
    secret: config.secret,
    timeoutMs: 5000,
    includeErrorBody: false,
  });
  return result.status !== undefined ? { ok: result.ok, status: result.status } : { ok: result.ok };
}
