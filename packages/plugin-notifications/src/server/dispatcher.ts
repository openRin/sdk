import type { RinD1Database } from "@openrin/contracts";
import { isMissingTableError, SETTING_KEYS } from "@openrin/core";
import type {
  NotificationEventDefinition,
  NotificationProviderDefinition,
  NotificationSendResult,
  NotifierService,
} from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import type { StoredWebhookConfig } from "@openrin/server/settings-store";
import { safeJsonParse } from "@openrin/server/utils";
import { resolveDeliveryScope } from "../delivery-scope.ts";
import { BUILTIN_NOTIFICATION_EVENTS } from "./events.ts";
import { resolveEffectiveSiteOrigin, resolvePayloadSiteOrigin } from "./linkify.ts";
import {
  type ChannelDeliveryOptions,
  dispatchRecipientNotification,
  isRecipientDispatch,
} from "./recipient-dispatch.ts";
import { parseSiteMetaRows, readSiteMeta, type SiteNotificationMeta } from "./site-meta.ts";
import { type ChannelTemplatesConfig, renderNotificationTemplate } from "./templates.ts";

export { readSiteMeta, resolveEffectiveSiteOrigin, type SiteNotificationMeta };

import { dispatchWebhook } from "./webhook.ts";

export interface NotificationChannelRow {
  id: number;
  name: string;
  provider_id: string;
  enabled: number;
  events_json: string;
  config_json: string;
  templates_json: string;
  last_status: string | null;
  last_error: string | null;
  last_sent_at: string | null;
  created_at: string;
  updated_at: string;
}

const FANOUT_THRESHOLD = 5;

function extractEntityIdString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function getNestedId(obj: unknown): string {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
  return extractEntityIdString((obj as Record<string, unknown>).id);
}

export function buildBroadcastIdempotencyKey(
  event: string,
  channelId: number,
  payload: Record<string, unknown>,
): string | undefined {
  const explicit = typeof payload.idempotencyKey === "string" ? payload.idempotencyKey.trim() : "";
  if (explicit) return `${explicit}:ch-${channelId}`;
  const entityId =
    getNestedId(payload.comment) ||
    getNestedId(payload.friend) ||
    getNestedId(payload.entry) ||
    extractEntityIdString(payload.entryId) ||
    extractEntityIdString(payload.commentId) ||
    extractEntityIdString(payload.id);
  if (!entityId) return undefined;
  return `rin:${event}:ch-${channelId}:${entityId.slice(0, 64)}`;
}

export interface DispatchNotificationOptions {
  siteOrigin?: string;
}

export function matchesEvent(
  events: readonly string[],
  event: string,
  eventDef?: NotificationEventDefinition,
): boolean {
  if (events.includes(event)) return true;
  if (events.includes("*")) {
    return !eventDef?.optInOnly && eventDef?.audience !== "recipient";
  }
  return false;
}

async function deliverToChannel(
  db: D1Database,
  env: RinEnv,
  provider: NotificationProviderDefinition,
  row: NotificationChannelRow,
  event: string,
  payload: Record<string, unknown>,
  siteMeta: SiteNotificationMeta,
  notifier: NotifierService,
  deliveryOpts?: ChannelDeliveryOptions,
): Promise<NotificationSendResult> {
  const channelConfig = safeJsonParse<Record<string, unknown>>(row.config_json, {});
  const templates = safeJsonParse<ChannelTemplatesConfig>(row.templates_json, {});
  const eventDef = notifier.listEvents?.().find((e) => e.id === event);
  const rendered = renderNotificationTemplate({
    event,
    payload,
    templates,
    siteName: siteMeta.siteName,
    siteOrigin: siteMeta.siteOrigin,
    locale: siteMeta.locale,
    timezone: siteMeta.timezone,
    category: provider.category,
    eventDef,
  });

  try {
    return await provider.send({
      event,
      payload,
      channelConfig,
      rendered,
      env: env as unknown as Record<string, unknown>,
      db: db as unknown as RinD1Database,
      siteName: siteMeta.siteName,
      siteOrigin: siteMeta.siteOrigin,
      ...(deliveryOpts?.recipientOverride
        ? { recipientOverride: deliveryOpts.recipientOverride }
        : {}),
      ...(deliveryOpts?.idempotencyKey ? { idempotencyKey: deliveryOpts.idempotencyKey } : {}),
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Provider send failed",
    };
  }
}

async function recordChannelStatusBatch(
  db: D1Database,
  updates: Array<{ id: number; result: NotificationSendResult }>,
): Promise<void> {
  if (updates.length === 0) return;
  const nowIso = new Date().toISOString();
  const stmts = updates.map(({ id, result }) =>
    db
      .prepare(
        "UPDATE notification_channels SET last_status = ?, last_error = ?, last_sent_at = ? WHERE id = ?",
      )
      .bind(
        result.ok ? "ok" : "error",
        result.ok ? null : (result.error ?? "Delivery failed").slice(0, 300),
        nowIso,
        id,
      ),
  );
  if (stmts.length === 1) {
    await stmts[0]!.run().catch((err) => {
      if (!isMissingTableError(err)) {
        console.error("[notifications] failed to update channel status:", err);
      }
    });
  } else {
    await db.batch(stmts).catch((err) => {
      if (!isMissingTableError(err)) {
        console.error("[notifications] failed to batch-update channel statuses:", err);
      }
    });
  }
}

export async function dispatchNotificationEvent(
  db: D1Database,
  env: RinEnv,
  notifier: NotifierService,
  event: string,
  payload: Record<string, unknown>,
  options?: DispatchNotificationOptions,
): Promise<void> {
  let rows: NotificationChannelRow[] = [];
  let settingsRows: Array<{ key: string; value_json: string }> = [];
  try {
    const [channelsRes, settingsRes] = await db.batch([
      db.prepare(
        "SELECT id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, last_sent_at, created_at, updated_at FROM notification_channels WHERE enabled = 1 ORDER BY id ASC",
      ),
      db
        .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?)")
        .bind(SETTING_KEYS.SITE_NAME, SETTING_KEYS.I18N_CONFIG, SETTING_KEYS.WEBHOOK_CONFIG),
    ]);
    rows = (channelsRes?.results ?? []) as NotificationChannelRow[];
    settingsRows = (settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>;
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    try {
      const settingsRes = await db
        .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?)")
        .bind(SETTING_KEYS.SITE_NAME, SETTING_KEYS.I18N_CONFIG, SETTING_KEYS.WEBHOOK_CONFIG)
        .all<{ key: string; value_json: string }>();
      settingsRows = settingsRes.results ?? [];
    } catch (settingsErr) {
      if (!isMissingTableError(settingsErr)) {
        console.error("[notifications] failed to read fallback site settings:", settingsErr);
      }
      settingsRows = [];
    }
  }

  const eventDef = notifier.listEvents?.().find((e) => e.id === event);
  const providers = new Map((notifier.listProviders?.() ?? []).map((p) => [p.id, p]));
  const overrideOrigin = resolvePayloadSiteOrigin(payload, options?.siteOrigin);
  const siteMeta = parseSiteMetaRows(settingsRows, env, overrideOrigin);

  if (isRecipientDispatch(eventDef, payload)) {
    await dispatchRecipientNotification({
      db,
      rows,
      providers,
      event,
      payload,
      deliver: (row, provider, deliveryOpts) =>
        deliverToChannel(db, env, provider, row, event, payload, siteMeta, notifier, deliveryOpts),
    });
    return;
  }

  const hasEnabledWebhook = rows.some((r) => r.provider_id === "webhook");
  if (!hasEnabledWebhook) {
    const webhookRaw = settingsRows.find((r) => r.key === SETTING_KEYS.WEBHOOK_CONFIG)?.value_json;
    const legacyWebhook = webhookRaw
      ? safeJsonParse<StoredWebhookConfig>(webhookRaw, { url: "", secret: "" })
      : { url: "", secret: "" };
    if (legacyWebhook.url) {
      await dispatchWebhook(legacyWebhook, event, payload);
    }
  }

  const matching = rows.filter((row) => {
    const provider = providers.get(row.provider_id);
    if (!provider) return false;
    if (
      provider.category === "email" &&
      resolveDeliveryScope(safeJsonParse<Record<string, unknown>>(row.config_json, {})) ===
        "recipient_only"
    ) {
      return false;
    }
    const events = safeJsonParse<string[]>(row.events_json, ["*"]);
    return matchesEvent(events, event, eventDef);
  });
  if (matching.length === 0) return;

  const queue = resolveTaskQueue(env);
  if (matching.length > FANOUT_THRESHOLD && queue) {
    await queue.binding.sendBatch(
      matching.map((row) => ({
        body: {
          type: "notifications:send-channel",
          data: {
            channelId: row.id,
            event,
            payload,
            ...(overrideOrigin ? { siteOrigin: overrideOrigin } : {}),
          },
        },
      })),
    );
    return;
  }

  const outcomes = await Promise.all(
    matching.map(async (row) => {
      const provider = providers.get(row.provider_id)!;
      const idempotencyKey = buildBroadcastIdempotencyKey(event, row.id, payload);
      const result = await deliverToChannel(
        db,
        env,
        provider,
        row,
        event,
        payload,
        siteMeta,
        notifier,
        idempotencyKey ? { idempotencyKey } : undefined,
      );
      return { id: row.id, result };
    }),
  );
  await recordChannelStatusBatch(db, outcomes);
}

export async function dispatchSingleChannelNotification(
  db: D1Database,
  env: RinEnv,
  notifier: NotifierService,
  channelId: number,
  event: string,
  payload: Record<string, unknown>,
  options?: { allowDisabled?: boolean; siteOrigin?: string; skipIdempotency?: boolean },
): Promise<NotificationSendResult> {
  const [channelRes, settingsRes] = await db.batch([
    db
      .prepare(
        "SELECT id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, last_sent_at, created_at, updated_at FROM notification_channels WHERE id = ?",
      )
      .bind(channelId),
    db
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
      .bind(SETTING_KEYS.SITE_NAME, SETTING_KEYS.I18N_CONFIG),
  ]);
  const row = (channelRes?.results?.[0] ?? null) as NotificationChannelRow | null;
  if (!row) {
    return { ok: false, error: "Channel not found" };
  }
  if (!options?.allowDisabled && row.enabled !== 1) {
    return { ok: false, error: "Channel is disabled" };
  }
  const provider = (notifier.listProviders?.() ?? []).find((p) => p.id === row.provider_id);
  if (!provider) {
    return { ok: false, error: `Unknown provider: ${row.provider_id}` };
  }
  const overrideOrigin = resolvePayloadSiteOrigin(payload, options?.siteOrigin);
  const settingsRows = (settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>;
  const siteMeta = parseSiteMetaRows(settingsRows, env, overrideOrigin);
  const idempotencyKey = options?.skipIdempotency
    ? undefined
    : buildBroadcastIdempotencyKey(event, row.id, payload);
  const result = await deliverToChannel(
    db,
    env,
    provider,
    row,
    event,
    payload,
    siteMeta,
    notifier,
    idempotencyKey ? { idempotencyKey } : undefined,
  );
  await recordChannelStatusBatch(db, [{ id: row.id, result }]);
  return result;
}

export function getSamplePayloadForEvent(
  notifier: NotifierService,
  eventId: string,
): Record<string, unknown> {
  const all = notifier.listEvents?.() ?? BUILTIN_NOTIFICATION_EVENTS;
  const found =
    all.find((e) => e.id === eventId) ??
    BUILTIN_NOTIFICATION_EVENTS.find((e) => e.id === "test.ping");
  return found?.samplePayload ?? { message: "Test notification from Rin" };
}
