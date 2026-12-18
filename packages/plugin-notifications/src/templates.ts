import type { NotificationEventDefinition } from "@openrin/plugin-kernel/server";

export interface ChannelTemplateEntry {
  subject?: string;
  body?: string;
}

export interface ChannelTemplatesConfig {
  default?: ChannelTemplateEntry;
  byEvent?: Record<string, ChannelTemplateEntry>;
}

export interface RenderedNotification {
  subject: string;
  html: string;
  text: string;
  jsonBody?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function readString(obj: Record<string, unknown> | null | undefined, key: string): string {
  if (!obj) return "";
  const val = obj[key];
  return typeof val === "string" ? val : typeof val === "number" ? String(val) : "";
}

function flattenPayload(
  obj: Record<string, unknown>,
  prefix: string,
  out: Record<string, string>,
  depth = 0,
): void {
  if (depth > 3) return;
  for (const [k, v] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${k}` : k;
    if (v === null || v === undefined) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[fullKey] = String(v);
    } else if (typeof v === "object" && !Array.isArray(v)) {
      flattenPayload(v as Record<string, unknown>, fullKey, out, depth + 1);
    }
  }
}

export function buildTemplateVariables(input: {
  event: string;
  payload: Record<string, unknown>;
  siteName: string;
  siteOrigin: string;
  timestamp: string;
  eventDef?: NotificationEventDefinition;
}): Record<string, string> {
  const { event, payload, siteName, siteOrigin, timestamp, eventDef } = input;
  const resolvedSiteName = siteName || "Rin";
  const vars: Record<string, string> = {
    siteName: resolvedSiteName,
    siteOrigin,
    event,
    timestamp,
    title: readString(payload, "title") || event,
    author: readString(payload, "authorName") || readString(payload, "author") || "",
    email: readString(payload, "email") || "",
    content:
      readString(payload, "summary") ||
      readString(payload, "message") ||
      readString(payload, "content") ||
      "",
    url: readString(payload, "url") || siteOrigin,
    status: readString(payload, "status"),
  };

  flattenPayload(payload, "payload", vars);
  if (eventDef?.extractVars) {
    Object.assign(vars, eventDef.extractVars(payload, { siteName: resolvedSiteName, siteOrigin }));
  }
  return vars;
}

function interpolate(
  template: string,
  vars: Record<string, string>,
  escapeFn: (val: string) => string,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const val = vars[key] ?? "";
    return escapeFn(val);
  });
}

function getDefaultEventTemplates(
  event: string,
  eventDef?: NotificationEventDefinition,
): { subject: string; body: string } {
  if (eventDef?.defaultTemplate) {
    return eventDef.defaultTemplate;
  }
  if (event === "test.ping") {
    return {
      subject: "[{{siteName}}] Test notification",
      body: "{{content}}\n\nSent at {{timestamp}}",
    };
  }
  return {
    subject: "[{{siteName}}] {{title}}",
    body: "{{content}}\n\n{{url}}\n\nTime: {{timestamp}}",
  };
}

export function renderNotificationTemplate(input: {
  event: string;
  payload: Record<string, unknown>;
  templates?: ChannelTemplatesConfig | null;
  siteName: string;
  siteOrigin: string;
  timestamp?: string;
  category?: "email" | "webhook" | "chat" | "custom";
  eventDef?: NotificationEventDefinition;
}): RenderedNotification {
  const timestamp = input.timestamp ?? new Date().toISOString();
  const vars = buildTemplateVariables({
    event: input.event,
    payload: input.payload,
    siteName: input.siteName,
    siteOrigin: input.siteOrigin,
    timestamp,
    eventDef: input.eventDef,
  });

  const fallback = getDefaultEventTemplates(input.event, input.eventDef);
  const byEvent = input.templates?.byEvent?.[input.event];
  const defaultEntry = input.templates?.default;

  const subjectTpl = byEvent?.subject?.trim() || defaultEntry?.subject?.trim() || fallback.subject;
  const bodyTpl = byEvent?.body?.trim() || defaultEntry?.body?.trim() || fallback.body;

  const subject = interpolate(subjectTpl, vars, (v) => v)
    .replace(/[\r\n]+/g, " ")
    .trim();
  const text = interpolate(bodyTpl, vars, (v) => v).trim();
  const htmlBody = interpolate(bodyTpl, vars, escapeHtml)
    .split(/\r?\n\r?\n/)
    .map((para) => `<p>${para.replace(/\r?\n/g, "<br/>")}</p>`)
    .join("");
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,sans-serif;line-height:1.6;color:#1f2937">${htmlBody}</body></html>`;

  if (input.category === "webhook") {
    const customWebhookTpl = byEvent?.body?.trim() || defaultEntry?.body?.trim();
    const jsonBody = customWebhookTpl
      ? interpolate(customWebhookTpl, vars, (v) => JSON.stringify(v).slice(1, -1))
      : JSON.stringify({
          event: input.event,
          timestamp,
          siteName: vars.siteName,
          siteOrigin: vars.siteOrigin,
          subject,
          text,
          data: input.payload,
        });
    return { subject, html, text, jsonBody };
  }

  return { subject, html, text };
}
