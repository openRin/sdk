import type { SupportedLocale } from "@openrin/contracts";
import type { PluginConfigField } from "@openrin/plugin-kernel/server";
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

export function localizeNotificationField(
  locale: SupportedLocale,
  field: PluginConfigField,
): { label: string; placeholder: string } {
  const loc = field.i18n?.[locale];
  const fallbackPlaceholder = "placeholder" in field ? (field.placeholder ?? "") : "";
  const locPlaceholder = loc && "placeholder" in loc ? loc.placeholder : undefined;
  return {
    label: loc?.label || field.label,
    placeholder: locPlaceholder || fallbackPlaceholder,
  };
}

export function resolveEventDefaultTemplate(
  event: NotificationEventDTO | undefined,
  locale: SupportedLocale,
): NotificationEventTemplateDTO | null {
  if (!event) return null;
  return event.defaultTemplate ?? event.defaultTemplates?.[locale] ?? null;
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
