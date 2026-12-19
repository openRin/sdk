import type { SupportedLocale } from "@openrin/contracts";
import type { PluginConfigField } from "@openrin/plugin-kernel/server";
import type { NotificationDeliveryScope } from "../delivery-scope.ts";
import type {
  ChannelTemplatesDTO,
  NotificationEventDTO,
  NotificationEventTemplateDTO,
} from "./api.ts";

export interface ChannelEditorTemplateState {
  default: { subject: string; body: string };
  byEvent: Record<string, { subject: string; body: string }>;
}

export function localizeNotificationMeta(
  locale: SupportedLocale,
  fallback: { name: string; description?: string },
  i18n?: Record<string, { name?: string; description?: string }>,
): { name: string; description: string } {
  const loc = i18n?.[locale];
  return {
    name: loc?.name || fallback.name,
    description: loc?.description || fallback.description || "",
  };
}

function pickLocalizedValue<T>(
  map: Readonly<Record<string, T | undefined>> | undefined,
  locale: string,
  extract: (entry: T) => string | undefined,
): string | undefined {
  if (!map) return undefined;
  const exact = map[locale];
  if (exact !== undefined) {
    const val = extract(exact)?.trim();
    if (val) return val;
  }

  const entries = Object.entries(map);
  const lower = locale.toLowerCase();
  for (const [k, entry] of entries) {
    if (entry !== undefined && k.toLowerCase() === lower) {
      const val = extract(entry)?.trim();
      if (val) return val;
    }
  }

  const base = lower.split(/[-_]/)[0];
  if (base) {
    for (const [k, entry] of entries) {
      if (entry !== undefined && k.toLowerCase() === base) {
        const val = extract(entry)?.trim();
        if (val) return val;
      }
    }
    for (const [k, entry] of entries) {
      if (entry !== undefined && k.toLowerCase().split(/[-_]/)[0] === base) {
        const val = extract(entry)?.trim();
        if (val) return val;
      }
    }
  }

  for (const [k, entry] of entries) {
    if (entry === undefined) continue;
    const kl = k.toLowerCase();
    if (kl === "en" || kl.startsWith("en-") || kl.startsWith("en_")) {
      const val = extract(entry)?.trim();
      if (val) return val;
    }
  }
  return undefined;
}

export function localizeNotificationField(
  locale: SupportedLocale,
  field: PluginConfigField,
): { label: string; description: string; placeholder: string } {
  const fallbackPlaceholder = "placeholder" in field ? (field.placeholder ?? "") : "";
  const label = pickLocalizedValue(field.i18n, locale, (e) => e.label) ?? field.label;
  const description =
    pickLocalizedValue(field.i18n, locale, (e) => e.description) ?? field.description ?? "";
  const placeholder =
    pickLocalizedValue(field.i18n, locale, (e) => {
      const p = (e as { readonly placeholder?: string }).placeholder;
      return typeof p === "string" ? p : undefined;
    }) ?? fallbackPlaceholder;
  return {
    label,
    description,
    placeholder,
  };
}

export function localizeNotificationOptionLabel(
  locale: SupportedLocale,
  option: { readonly label: string; readonly i18n?: Readonly<Record<string, string | undefined>> },
): string {
  return pickLocalizedValue(option.i18n, locale, (s) => s) ?? option.label;
}

export function resolveEventDefaultTemplate(
  event: NotificationEventDTO | undefined,
  locale: SupportedLocale,
): NotificationEventTemplateDTO | null {
  if (!event) return null;
  return event.defaultTemplate ?? event.defaultTemplates?.[locale] ?? null;
}

export function filterSubscribableEvents(
  events: readonly NotificationEventDTO[],
): NotificationEventDTO[] {
  return events.filter((e) => e.audience !== "recipient");
}

export function filterOptInEvents(events: readonly NotificationEventDTO[]): NotificationEventDTO[] {
  return events.filter((e) => e.audience !== "recipient" && Boolean(e.optInOnly));
}

export function filterTemplateEvents(
  events: readonly NotificationEventDTO[],
  providerCategory?: "email" | "webhook" | "chat" | "custom",
): NotificationEventDTO[] {
  if (providerCategory === "email") return [...events];
  return events.filter((e) => e.audience !== "recipient");
}

export function buildSubmittedChannelEvents(
  allEvents: boolean,
  selectedEvents: readonly string[],
  events: readonly NotificationEventDTO[],
  deliveryScope?: NotificationDeliveryScope,
): string[] {
  if (deliveryScope === "recipient_only") {
    return [];
  }
  const recipientIds = new Set(events.filter((e) => e.audience === "recipient").map((e) => e.id));
  if (allEvents) {
    const optInIds = new Set(filterOptInEvents(events).map((e) => e.id));
    const extras = selectedEvents.filter((id) => optInIds.has(id));
    return [...new Set(["*", ...extras])];
  }
  return [...new Set(selectedEvents.filter((id) => id !== "*" && !recipientIds.has(id)))];
}

export const BASE_TEMPLATE_VARIABLES: readonly string[] = [
  "siteName",
  "siteOrigin",
  "event",
  "timestamp",
  "timestampIso",
  "title",
  "author",
  "content",
  "url",
  "status",
];

export function resolveAvailableTemplateVariables(
  scope: string,
  events: readonly NotificationEventDTO[],
): string[] {
  if (scope !== "default") {
    const ev = events.find((e) => e.id === scope);
    if (ev?.variables.length) return [...new Set([...BASE_TEMPLATE_VARIABLES, ...ev.variables])];
  }
  return [...BASE_TEMPLATE_VARIABLES];
}

export function buildInitialTemplateState(tpl?: ChannelTemplatesDTO): ChannelEditorTemplateState {
  const byEvent: Record<string, { subject: string; body: string }> = {};
  for (const [k, v] of Object.entries(tpl?.byEvent ?? {})) {
    byEvent[k] = { subject: v.subject ?? "", body: v.body ?? "" };
  }
  return {
    default: {
      subject: tpl?.default?.subject ?? "",
      body: tpl?.default?.body ?? "",
    },
    byEvent,
  };
}

export function hasCustomTemplates(templates: ChannelEditorTemplateState): boolean {
  return Boolean(
    templates.default.subject ||
      templates.default.body ||
      Object.values(templates.byEvent).some((v) => v.subject || v.body),
  );
}

export function buildChannelTemplatesPayload(
  templates: ChannelEditorTemplateState,
): ChannelTemplatesDTO {
  const out: ChannelTemplatesDTO = {};
  const defSubj = templates.default.subject.trim();
  const defBody = templates.default.body.trim();
  if (defSubj || defBody) {
    out.default = {
      ...(defSubj ? { subject: defSubj } : {}),
      ...(defBody ? { body: defBody } : {}),
    };
  }
  const byEvent: Record<string, { subject?: string; body?: string }> = {};
  for (const [ev, entry] of Object.entries(templates.byEvent)) {
    const subj = entry.subject.trim();
    const body = entry.body.trim();
    if (subj || body) {
      byEvent[ev] = { ...(subj ? { subject: subj } : {}), ...(body ? { body } : {}) };
    }
  }
  if (Object.keys(byEvent).length > 0) out.byEvent = byEvent;
  return out;
}
