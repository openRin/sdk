import { SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { NotificationEventTemplate, NotifierService } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam, safeJsonParse } from "@openrin/server/utils";
import {
  dispatchSingleChannelNotification,
  getSamplePayloadForEvent,
  type NotificationChannelRow,
  readSiteMeta,
} from "./dispatcher.ts";
import {
  ChannelTestSchema,
  ChannelUpsertSchema,
  collectSecretKeys,
  maskChannelRow,
  mergeSecretConfig,
  normalizeChannelDeliveryConfig,
  resolvePersistedChannelEvents,
} from "./routes-helpers.ts";
import { resolveBuiltinEventTemplate } from "./templates.ts";

export function createNotificationsRoutes(notifier: NotifierService) {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", cacheScopeMiddleware("none"));

  app.get("/meta", async (c) => {
    const providers = notifier.listProviders?.() ?? [];
    const envRecord = c.env as unknown as Record<string, unknown>;
    const providerDtos = await Promise.all(
      providers.map(async (p) => ({
        id: p.id,
        name: p.name,
        description: p.description ?? "",
        category: p.category,
        i18n: p.i18n,
        supportsSubject: Boolean(p.supportsSubject),
        supportsHtml: Boolean(p.supportsHtml),
        configSchema: p.getConfigSchema ? p.getConfigSchema(envRecord) : p.configSchema,
        runtimeStatus: p.getRuntimeStatus
          ? await Promise.resolve(p.getRuntimeStatus(envRecord)).catch(() => ({ available: false }))
          : { available: true },
      })),
    );
    const siteMeta = await readSiteMeta(c.get("rawDb"), c.env as unknown as RinEnv);
    const events = (notifier.listEvents?.() ?? []).map((e) => {
      const defaultTemplates: Partial<Record<SupportedLocale, NotificationEventTemplate>> = {};
      for (const loc of SUPPORTED_LOCALES) {
        defaultTemplates[loc] = resolveBuiltinEventTemplate(e.id, e, loc);
      }
      return {
        id: e.id,
        name: e.name,
        description: e.description ?? "",
        i18n: e.i18n,
        variables: e.variables ?? [],
        optInOnly: Boolean(e.optInOnly),
        audience: e.audience ?? "admin",
        defaultTemplate: resolveBuiltinEventTemplate(e.id, e, siteMeta.locale),
        defaultTemplates,
      };
    });
    return c.json({ providers: providerDtos, events });
  });

  app.get("/channels", async (c) => {
    const rawDb = c.get("rawDb");
    const res = await rawDb
      .prepare(
        "SELECT id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, last_sent_at, created_at, updated_at FROM notification_channels ORDER BY id ASC",
      )
      .all<NotificationChannelRow>();
    const providers = new Map((notifier.listProviders?.() ?? []).map((p) => [p.id, p]));
    const items = (res.results ?? []).map((row) => {
      const provider = providers.get(row.provider_id);
      const secretKeys = provider ? collectSecretKeys(provider.configSchema) : new Set<string>();
      return maskChannelRow(row, secretKeys);
    });
    return c.json({ items });
  });

  app.post(
    "/channels",
    validateJson(ChannelUpsertSchema, "notifications.invalidPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const input = c.req.valid<{
        name: string;
        providerId: string;
        enabled?: boolean;
        events?: string[];
        config?: Record<string, unknown>;
        templates?: Record<string, unknown>;
      }>("json");

      const provider = (notifier.listProviders?.() ?? []).find((p) => p.id === input.providerId);
      if (!provider) {
        throw new AppError("VALIDATION_ERROR", 400, "notifications.unknownProvider");
      }

      const normalized = normalizeChannelDeliveryConfig(provider.category, input.config ?? {});
      if (!normalized.ok) {
        throw new AppError("VALIDATION_ERROR", 400, "notifications.invalidPayload");
      }
      const events = resolvePersistedChannelEvents(
        provider.category,
        input.events,
        normalized.config,
      );
      const nowIso = new Date().toISOString();
      const inserted = await rawDb
        .prepare(
          "INSERT INTO notification_channels (name, provider_id, enabled, events_json, config_json, templates_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
        )
        .bind(
          input.name,
          input.providerId,
          input.enabled === false ? 0 : 1,
          JSON.stringify(events),
          JSON.stringify(normalized.config),
          JSON.stringify(input.templates ?? {}),
          nowIso,
          nowIso,
        )
        .first<NotificationChannelRow>();

      const secretKeys = collectSecretKeys(provider.configSchema);
      return c.json({ item: maskChannelRow(inserted!, secretKeys) }, 201);
    },
  );

  app.put(
    "/channels/:id",
    validateJson(ChannelUpsertSchema, "notifications.invalidPayload"),
    async (c) => {
      const id = parseIdParam(c, "id", "notifications.invalidId");
      const rawDb = c.get("rawDb");
      const existing = await rawDb
        .prepare("SELECT * FROM notification_channels WHERE id = ?")
        .bind(id)
        .first<NotificationChannelRow>();
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "notifications.notFound");
      }

      const input = c.req.valid<{
        name: string;
        providerId: string;
        enabled?: boolean;
        events?: string[];
        config?: Record<string, unknown>;
        templates?: Record<string, unknown>;
      }>("json");

      const provider = (notifier.listProviders?.() ?? []).find((p) => p.id === input.providerId);
      if (!provider) {
        throw new AppError("VALIDATION_ERROR", 400, "notifications.unknownProvider");
      }

      const secretKeys = collectSecretKeys(provider.configSchema);
      const prevConfig = safeJsonParse<Record<string, unknown>>(existing.config_json, {});
      const normalized = normalizeChannelDeliveryConfig(provider.category, input.config ?? {});
      if (!normalized.ok) {
        throw new AppError("VALIDATION_ERROR", 400, "notifications.invalidPayload");
      }
      const mergedConfig = mergeSecretConfig(prevConfig, normalized.config, secretKeys);
      const events = resolvePersistedChannelEvents(provider.category, input.events, mergedConfig);
      const nowIso = new Date().toISOString();

      const updated = await rawDb
        .prepare(
          "UPDATE notification_channels SET name = ?, provider_id = ?, enabled = ?, events_json = ?, config_json = ?, templates_json = ?, updated_at = ? WHERE id = ? RETURNING *",
        )
        .bind(
          input.name,
          input.providerId,
          input.enabled === false ? 0 : 1,
          JSON.stringify(events),
          JSON.stringify(mergedConfig),
          JSON.stringify(input.templates ?? {}),
          nowIso,
          id,
        )
        .first<NotificationChannelRow>();

      return c.json({ item: maskChannelRow(updated!, secretKeys) });
    },
  );

  app.patch("/channels/:id/toggle", async (c) => {
    const id = parseIdParam(c, "id", "notifications.invalidId");
    const rawDb = c.get("rawDb");
    const existing = await rawDb
      .prepare("SELECT * FROM notification_channels WHERE id = ?")
      .bind(id)
      .first<NotificationChannelRow>();
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "notifications.notFound");
    }
    const nextEnabled = existing.enabled === 1 ? 0 : 1;
    const nowIso = new Date().toISOString();
    const updated = await rawDb
      .prepare(
        "UPDATE notification_channels SET enabled = ?, updated_at = ? WHERE id = ? RETURNING *",
      )
      .bind(nextEnabled, nowIso, id)
      .first<NotificationChannelRow>();
    const provider = (notifier.listProviders?.() ?? []).find((p) => p.id === existing.provider_id);
    const secretKeys = provider ? collectSecretKeys(provider.configSchema) : new Set<string>();
    return c.json({ item: maskChannelRow(updated!, secretKeys) });
  });

  app.delete("/channels/:id", async (c) => {
    const id = parseIdParam(c, "id", "notifications.invalidId");
    const rawDb = c.get("rawDb");
    const res = await rawDb
      .prepare("DELETE FROM notification_channels WHERE id = ?")
      .bind(id)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      throw new AppError("NOT_FOUND", 404, "notifications.notFound");
    }
    return c.json({ ok: true });
  });

  app.post(
    "/channels/:id/test",
    validateJson(ChannelTestSchema, "notifications.invalidPayload"),
    async (c) => {
      const id = parseIdParam(c, "id", "notifications.invalidId");
      const input = c.req.valid<{ event?: string }>("json");
      const event = input.event?.trim() || "test.ping";
      const payload = getSamplePayloadForEvent(notifier, event);
      const siteOrigin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
      const result = await dispatchSingleChannelNotification(
        c.get("rawDb"),
        c.env as unknown as RinEnv,
        notifier,
        id,
        event,
        payload,
        { allowDisabled: true, siteOrigin },
      );
      return c.json({ result });
    },
  );

  return app;
}
