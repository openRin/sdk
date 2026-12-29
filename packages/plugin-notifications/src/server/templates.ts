import { resolveEffectiveTimeZone, type SupportedLocale } from "@openrin/contracts";
import type {
  NotificationEventDefinition,
  NotificationEventTemplate,
} from "@openrin/plugin-kernel/server";
import { TEST_PING_DEFAULT_TEMPLATES } from "./events.ts";
import { linkifyPlainTextToHtml } from "./linkify.ts";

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

const GENERIC_DEFAULT_TEMPLATES: Record<SupportedLocale, NotificationEventTemplate> = {
  "zh-CN": {
    subject: "[{{siteName}}] {{title}}",
    body: "{{content}}\n\n查看详情：{{url}}\n时间：{{timestamp}}",
  },
  "zh-TW": {
    subject: "[{{siteName}}] {{title}}",
    body: "{{content}}\n\n查看詳情：{{url}}\n時間：{{timestamp}}",
  },
  ja: {
    subject: "[{{siteName}}] {{title}}",
    body: "{{content}}\n\n詳細を見る：{{url}}\n時刻：{{timestamp}}",
  },
  en: {
    subject: "[{{siteName}}] {{title}}",
    body: "{{content}}\n\nLink: {{url}}\nTime: {{timestamp}}",
  },
};

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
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

export function formatNotificationTimestamp(
  date: Date | string,
  locale: SupportedLocale,
  timezone?: string,
): string {
  const parsed = date instanceof Date ? date : new Date(date);
  const validDate = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const resolvedTz = resolveEffectiveTimeZone(timezone, locale);

  const formatWithTz = (tz: string): string => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "shortOffset",
    }).formatToParts(validDate);

    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value ?? "";
    const year = get("year");
    const month = get("month");
    const day = get("day");
    const hour = get("hour") === "24" ? "00" : get("hour");
    const minute = get("minute");
    const second = get("second");
    const rawOffset =
      get("timeZoneName")
        .replace(/^GMT/, "UTC")
        .replace(/^UTC[+-]0(?:0:00)?$/, "UTC") || "UTC";
    return `${year}-${month}-${day} ${hour}:${minute}:${second} (${rawOffset})`;
  };

  try {
    return formatWithTz(resolvedTz);
  } catch {
    try {
      return formatWithTz("UTC");
    } catch {
      return `${validDate.toISOString().replace("T", " ").slice(0, 19)} (UTC)`;
    }
  }
}

export function resolveBuiltinEventTemplate(
  event: string,
  eventDef: NotificationEventDefinition | undefined,
  locale: SupportedLocale,
): NotificationEventTemplate {
  const localizedDef = eventDef?.defaultTemplates?.[locale];
  if (localizedDef) return localizedDef;
  if (eventDef?.defaultTemplate) return eventDef.defaultTemplate;
  const fallbackDef = eventDef?.defaultTemplates?.en;
  if (fallbackDef) return fallbackDef;
  if (event === "test.ping") {
    return TEST_PING_DEFAULT_TEMPLATES[locale] ?? TEST_PING_DEFAULT_TEMPLATES.en;
  }
  return GENERIC_DEFAULT_TEMPLATES[locale] ?? GENERIC_DEFAULT_TEMPLATES.en;
}

export function buildTemplateVariables(input: {
  event: string;
  payload: Record<string, unknown>;
  siteName: string;
  siteOrigin: string;
  timestamp: string;
  timestampIso?: string;
  locale?: SupportedLocale;
  timezone?: string;
  eventDef?: NotificationEventDefinition;
}): Record<string, string> {
  const {
    event,
    payload,
    siteName,
    siteOrigin,
    timestamp,
    timestampIso,
    locale,
    timezone,
    eventDef,
  } = input;
  const resolvedSiteName = siteName || "Rin";
  const normalizedOrigin = siteOrigin.trim().replace(/\/+$/, "");
  const rawUrl = readString(payload, "url").trim();
  const isUnsafeUrl =
    !rawUrl || rawUrl.startsWith("//") || rawUrl.includes("\\") || hasControlChar(rawUrl);
  const resolvedUrl = isUnsafeUrl
    ? normalizedOrigin
    : rawUrl.startsWith("/") && normalizedOrigin
      ? `${normalizedOrigin}${rawUrl}`
      : rawUrl || normalizedOrigin;
  const vars: Record<string, string> = {
    siteName: resolvedSiteName,
    siteOrigin: normalizedOrigin,
    event,
    timestamp,
    timestampIso: timestampIso ?? timestamp,
    title: readString(payload, "title") || event,
    author: readString(payload, "authorName") || readString(payload, "author") || "",
    email: readString(payload, "email") || "",
    content:
      readString(payload, "summary") ||
      readString(payload, "message") ||
      readString(payload, "content") ||
      "",
    url: resolvedUrl,
    status: readString(payload, "status"),
  };

  flattenPayload(payload, "payload", vars);
  if (eventDef?.extractVars) {
    Object.assign(
      vars,
      eventDef.extractVars(payload, {
        siteName: resolvedSiteName,
        siteOrigin: normalizedOrigin,
        locale,
        timezone,
      }),
    );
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

export function renderNotificationTemplate(input: {
  event: string;
  payload: Record<string, unknown>;
  templates?: ChannelTemplatesConfig | null;
  siteName: string;
  siteOrigin: string;
  locale?: SupportedLocale;
  timezone?: string;
  timestamp?: string | Date;
  category?: "email" | "webhook" | "chat" | "custom";
  eventDef?: NotificationEventDefinition;
}): RenderedNotification {
  const locale: SupportedLocale = input.locale ?? "en";
  const resolvedTimezone = resolveEffectiveTimeZone(input.timezone, locale);
  const rawDate =
    input.timestamp instanceof Date
      ? input.timestamp
      : typeof input.timestamp === "string"
        ? new Date(input.timestamp)
        : new Date();
  const isValidDate = !Number.isNaN(rawDate.getTime());
  const timestampIso = isValidDate
    ? rawDate.toISOString()
    : typeof input.timestamp === "string"
      ? input.timestamp
      : new Date().toISOString();
  const timestamp = isValidDate
    ? formatNotificationTimestamp(rawDate, locale, resolvedTimezone)
    : timestampIso;

  const vars = buildTemplateVariables({
    event: input.event,
    payload: input.payload,
    siteName: input.siteName,
    siteOrigin: input.siteOrigin,
    timestamp,
    timestampIso,
    locale,
    timezone: resolvedTimezone,
    eventDef: input.eventDef,
  });

  const fallback = resolveBuiltinEventTemplate(input.event, input.eventDef, locale);
  const byEvent = input.templates?.byEvent?.[input.event];
  const defaultEntry = input.templates?.default;

  const subjectTpl = byEvent?.subject?.trim() || defaultEntry?.subject?.trim() || fallback.subject;
  const bodyTpl = byEvent?.body?.trim() || defaultEntry?.body?.trim() || fallback.body;

  const subject = interpolate(subjectTpl, vars, (v) => v)
    .replace(/[\r\n]+/g, " ")
    .trim();
  const text = interpolate(bodyTpl, vars, (v) => v).trim();
  const htmlBody = text
    .split(/\r?\n\r?\n/)
    .map((para) => `<p>${linkifyPlainTextToHtml(para).replace(/\r?\n/g, "<br/>")}</p>`)
    .join("");
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,sans-serif;line-height:1.6;color:#1f2937">${htmlBody}</body></html>`;

  if (input.category === "webhook") {
    const customWebhookTpl = byEvent?.body?.trim() || defaultEntry?.body?.trim();
    const jsonBody = customWebhookTpl
      ? interpolate(customWebhookTpl, vars, (v) => JSON.stringify(v).slice(1, -1))
      : JSON.stringify({
          event: input.event,
          timestamp: timestampIso,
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
