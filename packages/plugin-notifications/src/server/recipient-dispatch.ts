import type {
  NotificationEventDefinition,
  NotificationProviderDefinition,
  NotificationSendResult,
} from "@openrin/plugin-kernel/server";
import { safeJsonParse } from "@openrin/server/utils";
import { normalizeRecipientList } from "../providers/resend.ts";
import type { NotificationChannelRow } from "./dispatcher.ts";
import type { ChannelTemplatesConfig } from "./templates.ts";

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ChannelDeliveryOptions {
  readonly recipientOverride?: string;
  readonly idempotencyKey?: string;
}

export function isRecipientDispatch(
  eventDef: NotificationEventDefinition | undefined,
  payload: Record<string, unknown>,
): boolean {
  return eventDef?.audience === "recipient" || typeof payload.recipientEmail === "string";
}

function hasCustomTemplateForEvent(row: NotificationChannelRow, event: string): boolean {
  const templates = safeJsonParse<ChannelTemplatesConfig>(row.templates_json, {});
  const entry = templates.byEvent?.[event];
  return Boolean(entry?.subject?.trim() || entry?.body?.trim());
}

export function collectAdminEmailAddresses(
  emailChannels: readonly NotificationChannelRow[],
): Set<string> {
  const adminEmails = new Set<string>();
  for (const row of emailChannels) {
    const cfg = safeJsonParse<Record<string, unknown>>(row.config_json, {});
    for (const addr of normalizeRecipientList(cfg.to)) {
      adminEmails.add(addr.toLowerCase());
    }
  }
  return adminEmails;
}

export function pickRecipientEmailChannel(
  emailChannels: readonly NotificationChannelRow[],
  event: string,
): NotificationChannelRow | undefined {
  return (
    emailChannels.find((row) => {
      const events = safeJsonParse<string[]>(row.events_json, ["*"]);
      return events.includes(event) || hasCustomTemplateForEvent(row, event);
    }) ?? emailChannels[0]
  );
}

export async function dispatchRecipientNotification(input: {
  readonly db: D1Database;
  readonly rows: readonly NotificationChannelRow[];
  readonly providers: ReadonlyMap<string, NotificationProviderDefinition>;
  readonly event: string;
  readonly payload: Record<string, unknown>;
  readonly deliver: (
    row: NotificationChannelRow,
    provider: NotificationProviderDefinition,
    opts: ChannelDeliveryOptions,
  ) => Promise<NotificationSendResult>;
}): Promise<void> {
  const { db, rows, providers, event, payload, deliver } = input;
  const recipientEmail = String(payload.recipientEmail ?? "").trim();
  if (!recipientEmail || !BASIC_EMAIL_RE.test(recipientEmail)) {
    return;
  }

  const emailChannels = rows.filter((row) => providers.get(row.provider_id)?.category === "email");
  if (emailChannels.length === 0) {
    return;
  }

  if (
    payload.dedupeAgainstAdminChannel === true &&
    collectAdminEmailAddresses(emailChannels).has(recipientEmail.toLowerCase())
  ) {
    return;
  }

  const targetRow = pickRecipientEmailChannel(emailChannels, event);
  if (!targetRow) return;
  const provider = providers.get(targetRow.provider_id);
  if (!provider) return;

  const rawKey = typeof payload.idempotencyKey === "string" ? payload.idempotencyKey.trim() : "";
  const idempotencyKey = rawKey || undefined;

  try {
    const result = await deliver(targetRow, provider, {
      recipientOverride: recipientEmail,
      idempotencyKey,
    });
    if (result.ok) {
      const nowIso = new Date().toISOString();
      await db
        .prepare("UPDATE notification_channels SET last_sent_at = ? WHERE id = ?")
        .bind(nowIso, targetRow.id)
        .run()
        .catch(() => {});
    }
  } catch {
    // Never let a single visitor email failure throw or poison channel health
  }
}
