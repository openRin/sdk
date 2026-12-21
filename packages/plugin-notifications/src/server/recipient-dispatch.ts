import { isMissingTableError } from "@openrin/core";
import type {
  NotificationEventDefinition,
  NotificationProviderDefinition,
  NotificationSendResult,
} from "@openrin/plugin-kernel/server";
import { safeJsonParse } from "@openrin/server/utils";
import { type NotificationDeliveryScope, resolveDeliveryScope } from "../delivery-scope.ts";
import { normalizeRecipientList } from "../providers/resend.ts";
import type { NotificationChannelRow } from "./dispatcher.ts";
import type { ChannelTemplatesConfig } from "./templates.ts";

function getRowDeliveryScope(row: NotificationChannelRow): NotificationDeliveryScope {
  return resolveDeliveryScope(safeJsonParse<Record<string, unknown>>(row.config_json, {}));
}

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
    if (resolveDeliveryScope(cfg) === "recipient_only") continue;
    for (const addr of normalizeRecipientList(cfg.to)) {
      adminEmails.add(addr.toLowerCase());
    }
  }
  return adminEmails;
}

export function orderRecipientEmailChannels(
  emailChannels: readonly NotificationChannelRow[],
  event: string,
): NotificationChannelRow[] {
  const explicit: NotificationChannelRow[] = [];
  const recipientScoped: NotificationChannelRow[] = [];
  const dedicatedOrNonCf: NotificationChannelRow[] = [];
  const rest: NotificationChannelRow[] = [];

  for (const row of emailChannels) {
    const scope = getRowDeliveryScope(row);
    if (scope === "admin_only") continue;
    const events = safeJsonParse<string[]>(row.events_json, ["*"]);
    if (events.includes(event) || hasCustomTemplateForEvent(row, event)) {
      explicit.push(row);
    } else if (scope === "recipient_only") {
      recipientScoped.push(row);
    } else if (events.length === 0 || row.provider_id !== "email-cloudflare") {
      dedicatedOrNonCf.push(row);
    } else {
      rest.push(row);
    }
  }
  return [...explicit, ...recipientScoped, ...dedicatedOrNonCf, ...rest];
}

export function pickRecipientEmailChannel(
  emailChannels: readonly NotificationChannelRow[],
  event: string,
): NotificationChannelRow | undefined {
  return orderRecipientEmailChannels(emailChannels, event)[0];
}

function shouldFallbackRecipientError(error?: string): boolean {
  if (!error) return false;
  return error.includes("E_RECIPIENT_PLAN_RESTRICTED") || error.includes("E_RECIPIENT_NOT_ALLOWED");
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

  const ordered = orderRecipientEmailChannels(emailChannels, event);
  const rawKey = typeof payload.idempotencyKey === "string" ? payload.idempotencyKey.trim() : "";
  const idempotencyKey = rawKey || undefined;

  for (let i = 0; i < ordered.length; i += 1) {
    const targetRow = ordered[i];
    if (!targetRow) continue;
    const provider = providers.get(targetRow.provider_id);
    if (!provider) continue;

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
          .catch((err) => {
            if (!isMissingTableError(err)) {
              console.error("[notifications] failed to update last_sent_at:", err);
            }
          });
        return;
      }
      const hasNext = i + 1 < ordered.length;
      if (!hasNext) return;
      const events = safeJsonParse<string[]>(targetRow.events_json, ["*"]);
      const isExplicit = events.includes(event) || hasCustomTemplateForEvent(targetRow, event);
      if (isExplicit && !shouldFallbackRecipientError(result.error)) {
        return;
      }
    } catch (err) {
      // Never let a single visitor email failure throw or poison channel health
      console.error(`[notifications] recipient delivery failed for channel ${targetRow.id}:`, err);
      if (i + 1 >= ordered.length) return;
    }
  }
}
