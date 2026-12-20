import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { SETTING_KEYS } from "@openrin/core";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { NotifierService } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { Router } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { NOTIFICATIONS_MIGRATIONS } from "../migrations.ts";
import {
  buildBroadcastIdempotencyKey,
  dispatchNotificationEvent,
  dispatchSingleChannelNotification,
} from "../server/dispatcher.ts";
import { createNotificationsRoutes } from "../server/routes.ts";
import { dispatchWebhook } from "../server/webhook.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

function createTracingNotificationsDb() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) sqlite.exec(mig.sql);
  for (const mig of NOTIFICATIONS_MIGRATIONS) sqlite.exec(mig.sql);
  const base = createSqliteD1Mock(sqlite);
  const trace: Array<{ kind: string; sql: string }> = [];
  const d1 = {
    prepare: (sql: string) => {
      const stmt = base.prepare(sql);
      const wrap = (s: D1PreparedStatement): D1PreparedStatement =>
        ({
          bind: (...vals: unknown[]) => wrap(s.bind(...vals)),
          first: async <T = unknown>() => {
            trace.push({ kind: "first", sql });
            return s.first<T>();
          },
          all: async <T = unknown>() => {
            trace.push({ kind: "all", sql });
            return s.all<T>();
          },
          run: async () => {
            trace.push({ kind: "run", sql });
            return s.run();
          },
        }) as unknown as D1PreparedStatement;
      return wrap(stmt);
    },
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      const start = trace.length;
      const res = await base.batch<T>(stmts);
      const inner = trace.splice(start);
      trace.push({ kind: "batch", sql: inner.map((e) => e.sql).join(" || ") });
      return res;
    },
    withSession: () => d1,
  } as unknown as D1Database;
  return { sqlite, d1, trace };
}

describe("notifications SQL & RTT optimizations", () => {
  test("0002_drop_provider_idx.sql drops notification_channels_provider_idx", () => {
    const { sqlite } = createTracingNotificationsDb();
    const idx = sqlite.query("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{
      name: string;
    }>;
    const names = new Set(idx.map((r) => r.name));
    expect(names.has("notification_channels_provider_idx")).toBe(false);
    expect(names.has("notification_channels_enabled_idx")).toBe(true);
  });

  test("batches channels + site_settings and hoists siteMeta out of recipient fallback loop", async () => {
    const { sqlite, d1, trace } = createTracingNotificationsDb();
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
      .run(SETTING_KEYS.SITE_NAME, JSON.stringify("OptSite"));
    sqlite
      .prepare(
        "INSERT INTO notification_channels (name, provider_id, enabled, events_json, config_json) VALUES (?, ?, 1, ?, ?)",
      )
      .run("Primary Email", "mock-email-1", JSON.stringify(["*"]), JSON.stringify({}));
    sqlite
      .prepare(
        "INSERT INTO notification_channels (name, provider_id, enabled, events_json, config_json) VALUES (?, ?, 1, ?, ?)",
      )
      .run("Backup Email", "mock-email-2", JSON.stringify(["*"]), JSON.stringify({}));

    const seenSiteNames: string[] = [];
    const notifier: NotifierService = {
      notify: async () => {},
      enqueue: async () => {},
      listEvents: () => [{ id: "comment.replied", name: "Reply", audience: "recipient" }],
      listProviders: () => [
        {
          id: "mock-email-1",
          name: "Mock 1",
          category: "email",
          configSchema: [],
          send: async (ctx) => {
            seenSiteNames.push(ctx.siteName);
            return { ok: false, error: "E_RECIPIENT_PLAN_RESTRICTED" };
          },
        },
        {
          id: "mock-email-2",
          name: "Mock 2",
          category: "email",
          configSchema: [],
          send: async (ctx) => {
            seenSiteNames.push(ctx.siteName);
            return { ok: true };
          },
        },
      ],
    };

    trace.length = 0;
    await dispatchNotificationEvent(
      d1,
      { DB: d1, SITE_ORIGIN: "https://opt.example" } as unknown as RinEnv,
      notifier,
      "comment.replied",
      { recipientEmail: "reader@example.com" },
    );
    expect(seenSiteNames).toEqual(["OptSite", "OptSite"]);
    const batches = trace.filter(
      (t) =>
        t.kind === "batch" &&
        t.sql.includes("notification_channels") &&
        t.sql.includes("site_settings"),
    );
    expect(batches).toHaveLength(1);
    expect(trace.filter((t) => t.kind !== "batch" && t.sql.includes("site_settings"))).toHaveLength(
      0,
    );

    trace.length = 0;
    const singleRes = await dispatchSingleChannelNotification(
      d1,
      { DB: d1, SITE_ORIGIN: "https://opt.example" } as unknown as RinEnv,
      notifier,
      2,
      "test.ping",
      {},
    );
    expect(singleRes.ok).toBe(true);
    expect(trace.filter((t) => t.kind === "batch")).toHaveLength(1);
    expect(trace.filter((t) => t.kind !== "batch" && t.sql.includes("site_settings"))).toHaveLength(
      0,
    );
  });

  test("PATCH /channels/:id/toggle executes a single atomic UPDATE ... RETURNING *", async () => {
    const { sqlite, d1, trace } = createTracingNotificationsDb();
    sqlite
      .prepare(
        "INSERT INTO notification_channels (id, name, provider_id, enabled, events_json, config_json) VALUES (1, 'Ch', 'webhook', 1, '[\"*\"]', '{}')",
      )
      .run();

    const notifier: NotifierService = {
      notify: async () => {},
      enqueue: async () => {},
      listProviders: () => [],
      listEvents: () => [],
    };
    const app = new Router();
    app.onError((err, c) => {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status);
      }
      return c.json({ error: { code: "INTERNAL", message: String(err) } }, 500);
    });
    app.use("*", async (c, next) => {
      c.set("rawDb" as never, d1 as never);
      c.set("user" as never, { id: 1, role: "admin" } as never);
      await next();
    });
    app.route("/notifications", createNotificationsRoutes(notifier) as never);

    trace.length = 0;
    const res1 = await app.fetch(
      new Request("https://example.test/notifications/channels/1/toggle", { method: "PATCH" }),
      { DB: d1 },
    );
    expect(res1.status).toBe(200);
    expect(((await res1.json()) as { item: { enabled: boolean } }).item.enabled).toBe(false);
    expect(trace).toHaveLength(1);
    expect(trace[0]?.sql).toContain("CASE WHEN enabled = 1 THEN 0 ELSE 1 END");

    trace.length = 0;
    const res2 = await app.fetch(
      new Request("https://example.test/notifications/channels/1/toggle", { method: "PATCH" }),
      { DB: d1 },
    );
    expect(res2.status).toBe(200);
    expect(((await res2.json()) as { item: { enabled: boolean } }).item.enabled).toBe(true);
    expect(trace).toHaveLength(1);

    const res404 = await app.fetch(
      new Request("https://example.test/notifications/channels/999/toggle", { method: "PATCH" }),
      { DB: d1 },
    );
    expect(res404.status).toBe(404);
  });

  test("buildBroadcastIdempotencyKey extracts nested entity IDs and never falls back to slug or 'event'", () => {
    expect(
      buildBroadcastIdempotencyKey("comment.created", 1, {
        entryId: 10,
        entrySlug: "same-post",
        comment: { id: 101, content: "First" },
      }),
    ).toBe("rin:comment.created:ch-1:101");
    expect(
      buildBroadcastIdempotencyKey("comment.created", 1, {
        entryId: 10,
        entrySlug: "same-post",
        comment: { id: 102, content: "Second" },
      }),
    ).toBe("rin:comment.created:ch-1:102");

    expect(
      buildBroadcastIdempotencyKey("friend.applied", 2, {
        friend: { id: 7, name: "Alice" },
      }),
    ).toBe("rin:friend.applied:ch-2:7");
    expect(
      buildBroadcastIdempotencyKey("friend.applied", 2, {
        friend: { id: 8, name: "Bob" },
      }),
    ).toBe("rin:friend.applied:ch-2:8");

    expect(
      buildBroadcastIdempotencyKey("entry.published", 3, {
        entry: { id: 55 },
        slug: "ignored-slug",
      }),
    ).toBe("rin:entry.published:ch-3:55");

    // Never falls back to "event", entrySlug, or slug when no real entity ID is present
    expect(
      buildBroadcastIdempotencyKey("comment.created", 1, { entrySlug: "post-a" }),
    ).toBeUndefined();
    expect(buildBroadcastIdempotencyKey("entry.published", 1, { slug: "post-a" })).toBeUndefined();
    expect(buildBroadcastIdempotencyKey("test.ping", 1, { message: "hi" })).toBeUndefined();

    // Explicit caller-supplied key is preserved per channel
    expect(buildBroadcastIdempotencyKey("custom.event", 4, { idempotencyKey: "req-abc" })).toBe(
      "req-abc:ch-4",
    );
  });

  test("POST /channels/:id/test omits idempotencyKey for repeated manual test sends", async () => {
    const { sqlite, d1 } = createTracingNotificationsDb();
    sqlite
      .prepare(
        "INSERT INTO notification_channels (id, name, provider_id, enabled, events_json, config_json) VALUES (1, 'Email', 'mock-email', 1, '[\"*\"]', '{}')",
      )
      .run();

    const seenKeys: Array<string | undefined> = [];
    const notifier: NotifierService = {
      notify: async () => {},
      enqueue: async () => {},
      listProviders: () => [
        {
          id: "mock-email",
          name: "Mock Email",
          category: "email",
          configSchema: [],
          send: async (ctx) => {
            seenKeys.push(ctx.idempotencyKey);
            return { ok: true };
          },
        },
      ],
      listEvents: () => [
        {
          id: "comment.created",
          name: "Comment Created",
          samplePayload: { comment: { id: 999 }, entryId: 42 },
        },
      ],
    };

    const app = new Router();
    app.use("*", async (c, next) => {
      c.set("rawDb" as never, d1 as never);
      c.set("user" as never, { id: 1, role: "admin" } as never);
      await next();
    });
    app.route("/notifications", createNotificationsRoutes(notifier) as never);

    for (let i = 0; i < 2; i++) {
      const res = await app.fetch(
        new Request("https://example.test/notifications/channels/1/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event: "comment.created" }),
        }),
        { DB: d1 },
      );
      expect(res.status).toBe(200);
    }
    expect(seenKeys).toEqual([undefined, undefined]);
  });

  test("dispatchWebhook enforces SSRF host checks, sets redirect: manual, and cancels response body", async () => {
    const originalFetch = globalThis.fetch;
    let seenUrl = "";
    let seenRedirect: RequestRedirect | undefined;
    let canceled = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenRedirect = init?.redirect;
      const body = new ReadableStream({
        cancel() {
          canceled = true;
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof fetch;

    try {
      const okRes = await dispatchWebhook({ url: "https://hooks.example.com/hook" }, "test.ping", {
        ok: true,
      });
      expect(okRes).toEqual({ ok: true, status: 200 });
      expect(seenUrl).toBe("https://hooks.example.com/hook");
      expect(seenRedirect).toBe("manual");
      expect(canceled).toBe(true);

      let fetchCalls = 0;
      globalThis.fetch = (async () => {
        fetchCalls += 1;
        return new Response("should not be called", { status: 200 });
      }) as unknown as typeof fetch;

      for (const blockedUrl of [
        "http://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1:8080/hook",
        "http://192.168.1.50:9000/hook",
        "http://[::1]/hook",
        "http://localhost/hook",
        "http://0x7f000001/hook",
      ]) {
        const blockedRes = await dispatchWebhook({ url: blockedUrl }, "test.ping", { ok: true });
        expect(blockedRes).toEqual({ ok: false });
      }
      expect(fetchCalls).toBe(0);

      globalThis.fetch = (async (
        _input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        expect(init?.redirect).toBe("manual");
        return new Response(null, {
          status: 302,
          headers: { Location: "http://169.254.169.254/latest/meta-data/" },
        });
      }) as unknown as typeof fetch;
      const redirectRes = await dispatchWebhook(
        { url: "https://hooks.example.com/redirect" },
        "test.ping",
        { ok: true },
      );
      expect(redirectRes).toEqual({ ok: false, status: 302 });

      let errCanceled = false;
      globalThis.fetch = (async () => {
        const body = new ReadableStream({
          cancel() {
            errCanceled = true;
          },
        });
        return new Response(body, { status: 500 });
      }) as unknown as typeof fetch;
      const errRes = await dispatchWebhook({ url: "https://hooks.example.com/err" }, "test.ping", {
        ok: true,
      });
      expect(errRes).toEqual({ ok: false, status: 500 });
      expect(errCanceled).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
