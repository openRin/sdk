import {
  type I18nSettings,
  type RinD1Database,
  resolveEffectiveTimeZone,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import {
  DEFAULT_I18N_SETTINGS,
  isMissingTableError,
  readSetting,
  SETTING_KEYS,
} from "@openrin/core";
import type {
  NotificationProviderDefinition,
  NotificationSendResult,
  NotifierService,
} from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import type { StoredWebhookConfig } from "@openrin/server/settings-store";
import { safeJsonParse } from "@openrin/server/utils";
import { BUILTIN_NOTIFICATION_EVENTS } from "./events.ts";
import { resolveEffectiveSiteOrigin, resolvePayloadSiteOrigin } from "./linkify.ts";
import { type ChannelTemplatesConfig, renderNotificationTemplate } from "./templates.ts";

export { resolveEffectiveSiteOrigin };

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

export interface SiteNotificationMeta {
  siteName: string;
  siteOrigin: string;
  locale: SupportedLocale;
  timezone: string;
}

export interface DispatchNotificationOptions {
  siteOrigin?: string;
}

export async function readSiteMeta(
  db: D1Database,
  env: RinEnv,
  siteOriginOverride?: string,
): Promise<SiteNotificationMeta> {
  let siteName = "Rin";
  let locale: SupportedLocale = DEFAULT_I18N_SETTINGS.defaultLocale;
  let rawTimezone: string | undefined;

  try {
    const res = await db
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
      .bind(SETTING_KEYS.SITE_NAME, SETTING_KEYS.I18N_CONFIG)
      .all<{ key: string; value_json: string }>();
    for (const row of res.results ?? []) {
      if (row.key === SETTING_KEYS.SITE_NAME) {
        const parsed = safeJsonParse<unknown>(row.value_json, "");
        if (typeof parsed === "string" && parsed.trim()) {
          siteName = parsed.trim();
        }
      } else if (row.key === SETTING_KEYS.I18N_CONFIG) {
        const parsed = safeJsonParse<Partial<I18nSettings>>(row.value_json, {});
        if (
          typeof parsed.defaultLocale === "string" &&
          (SUPPORTED_LOCALES as readonly string[]).includes(parsed.defaultLocale)
        ) {
          locale = parsed.defaultLocale as SupportedLocale;
        }
        if (typeof parsed.timezone === "string" && parsed.timezone.trim()) {
          rawTimezone = parsed.timezone.trim();
        }
      }
    }
  } catch {
    // Fall back to defaults when site_settings is unavailable
  }

  const siteOrigin = resolveEffectiveSiteOrigin(siteOriginOverride, env.SITE_ORIGIN);
  const timezone = resolveEffectiveTimeZone(rawTimezone, locale);
  return { siteName, siteOrigin, locale, timezone };
}

function matchesEvent(events: readonly string[], event: string): boolean {
  return events.includes("*") || events.includes(event);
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
    await stmts[0]!.run().catch(() => {});
  } else {
    await db.batch(stmts).catch(() => {});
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
  try {
    const res = await db
      .prepare(
        "SELECT id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, last_sent_at, created_at, updated_at FROM notification_channels WHERE enabled = 1 ORDER BY id ASC",
      )
      .all<NotificationChannelRow>();
    rows = res.results ?? [];
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  const hasEnabledWebhook = rows.some((r) => r.provider_id === "webhook");
  if (!hasEnabledWebhook) {
    const legacyWebhook = await readSetting<StoredWebhookConfig>(db, SETTING_KEYS.WEBHOOK_CONFIG, {
      url: "",
      secret: "",
    });
    if (legacyWebhook.url) {
      await dispatchWebhook(legacyWebhook, event, payload);
    }
  }

  const providers = new Map((notifier.listProviders?.() ?? []).map((p) => [p.id, p]));
  const matching = rows.filter((row) => {
    if (!providers.has(row.provider_id)) return false;
    const events = safeJsonParse<string[]>(row.events_json, ["*"]);
    return matchesEvent(events, event);
  });
  if (matching.length === 0) return;

  const overrideOrigin = resolvePayloadSiteOrigin(payload, options?.siteOrigin);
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

  const siteMeta = await readSiteMeta(db, env, overrideOrigin);
  const outcomes = await Promise.all(
    matching.map(async (row) => {
      const provider = providers.get(row.provider_id)!;
      const result = await deliverToChannel(
        db,
        env,
        provider,
        row,
        event,
        payload,
        siteMeta,
        notifier,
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
  options?: { allowDisabled?: boolean; siteOrigin?: string },
): Promise<NotificationSendResult> {
  const row = await db
    .prepare(
      "SELECT id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, last_sent_at, created_at, updated_at FROM notification_channels WHERE id = ?",
    )
    .bind(channelId)
    .first<NotificationChannelRow>();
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
  const siteMeta = await readSiteMeta(db, env, overrideOrigin);
  const result = await deliverToChannel(db, env, provider, row, event, payload, siteMeta, notifier);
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
