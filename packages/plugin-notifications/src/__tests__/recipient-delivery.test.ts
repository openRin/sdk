import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type {
  NotificationEventDefinition,
  NotificationProviderDefinition,
  NotifierService,
} from "@openrin/plugin-kernel/server";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { createApiApp } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { NOTIFICATIONS_MIGRATIONS } from "../migrations.ts";
import { cloudflareEmailProvider } from "../providers/cloudflare-email.ts";
import { resendEmailProvider } from "../providers/resend.ts";
import { webhookProvider } from "../providers/webhook.ts";
import { dispatchNotificationEvent, matchesEvent } from "../server/dispatcher.ts";
import {
  collectAdminEmailAddresses,
  orderRecipientEmailChannels,
} from "../server/recipient-dispatch.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-helpers.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  for (const mig of NOTIFICATIONS_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  return { sqlite, d1: createSqliteD1Mock(sqlite) };
}

function createNotifier(
  events: readonly NotificationEventDefinition[],
  providers: readonly NotificationProviderDefinition[] = [
    webhookProvider,
    resendEmailProvider,
    cloudflareEmailProvider,
  ],
): NotifierService {
  return {
    async notify() {},
    listProviders: () => providers,
    listEvents: () => events,
  };
}

function insertChannel(
  sqlite: Database,
  input: {
    id?: number;
    name: string;
    providerId: string;
    enabled?: number;
    events: string[];
    config: Record<string, unknown>;
    templates?: Record<string, unknown>;
    lastStatus?: string | null;
    lastError?: string | null;
  },
) {
  const now = "2026-12-18T10:00:00.000Z";
  if (input.id !== undefined) {
    sqlite
      .prepare(
        "INSERT INTO notification_channels (id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.id,
        input.name,
        input.providerId,
        input.enabled ?? 1,
        JSON.stringify(input.events),
        JSON.stringify(input.config),
        JSON.stringify(input.templates ?? {}),
        input.lastStatus ?? null,
        input.lastError ?? null,
        now,
        now,
      );
  } else {
    sqlite
      .prepare(
        "INSERT INTO notification_channels (name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.name,
        input.providerId,
        input.enabled ?? 1,
        JSON.stringify(input.events),
        JSON.stringify(input.config),
        JSON.stringify(input.templates ?? {}),
        input.lastStatus ?? null,
        input.lastError ?? null,
        now,
        now,
      );
  }
}

describe("optInOnly event matching & dispatch", () => {
  test("matchesEvent excludes optInOnly and recipient events from wildcard *", () => {
    const optInEvent: NotificationEventDefinition = {
      id: "entry.published",
      name: "Entry Published",
      optInOnly: true,
    };
    const recipientEvent: NotificationEventDefinition = {
      id: "comment.replyNotice",
      name: "Comment Reply Notice",
      audience: "recipient",
    };
    const normalEvent: NotificationEventDefinition = {
      id: "comment.created",
      name: "New Comment",
    };

    expect(matchesEvent(["*"], "comment.created", normalEvent)).toBe(true);
    expect(matchesEvent(["*"], "entry.published", optInEvent)).toBe(false);
    expect(matchesEvent(["entry.published"], "entry.published", optInEvent)).toBe(true);
    expect(matchesEvent(["*", "entry.published"], "entry.published", optInEvent)).toBe(true);
    expect(matchesEvent(["*"], "comment.replyNotice", recipientEvent)).toBe(false);
  });

  test("optInOnly event skips wildcard channels and delivers only to explicit subscribers", async () => {
    const { sqlite, d1 } = setupDb();
    insertChannel(sqlite, {
      id: 1,
      name: "Wildcard Webhook",
      providerId: "webhook",
      events: ["*"],
      config: { url: "https://hooks.example/wildcard" },
    });
    insertChannel(sqlite, {
      id: 2,
      name: "Explicit Webhook",
      providerId: "webhook",
      events: ["entry.published"],
      config: { url: "https://hooks.example/explicit" },
    });

    const calledUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const notifier = createNotifier([
      { id: "entry.published", name: "Entry Published", optInOnly: true },
    ]);

    await dispatchNotificationEvent(
      d1 as never,
      { SITE_ORIGIN: "https://blog.example" } as never,
      notifier,
      "entry.published",
      { title: "Hello World" },
    );

    expect(calledUrls).toEqual(["https://hooks.example/explicit"]);
  });
});

describe("direct recipient email delivery & idempotency", () => {
  test("Resend & Cloudflare Email providers honor recipientOverride and Resend Idempotency-Key", async () => {
    const { d1 } = setupDb();

    // 1) Resend provider
    let resendHeaders: Record<string, string> = {};
    let resendBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      resendHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      resendBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: "re_direct" }), { status: 200 });
    }) as typeof fetch;

    const resendResult = await resendEmailProvider.send({
      event: "comment.replyNotice",
      payload: {},
      channelConfig: {
        apiKey: "re_live_123",
        from: "Rin <noreply@example.com>",
        to: ["admin@example.com", "team@example.com"],
      },
      rendered: { subject: "New reply", html: "<p>Hi</p>", text: "Hi" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
      recipientOverride: " visitor@example.com ",
      idempotencyKey: " comment-reply-42 ",
    });

    expect(resendResult.ok).toBe(true);
    expect(resendBody.to).toEqual(["visitor@example.com"]);
    expect(resendHeaders["idempotency-key"]).toBe("comment-reply-42");

    // 2) Cloudflare Email binding
    const bindingMsgs: Array<Record<string, unknown>> = [];
    const cfBindingRes = await cloudflareEmailProvider.send({
      event: "comment.replyNotice",
      payload: {},
      channelConfig: {
        from: "noreply@example.com",
        fromName: "Rin",
        to: ["admin@example.com", "team@example.com"],
      },
      rendered: { subject: "New reply", html: "<p>Hi</p>", text: "Hi" },
      env: {
        EMAIL: {
          async send(msg: Record<string, unknown>) {
            bindingMsgs.push(msg);
          },
        },
      },
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
      recipientOverride: "reader@example.com",
    });

    expect(cfBindingRes.ok).toBe(true);
    expect(bindingMsgs).toHaveLength(1);
    expect(bindingMsgs[0]!.to).toBe("reader@example.com");

    // 3) Cloudflare Email REST fallback
    let cfRestBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      cfRestBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as typeof fetch;

    const cfRestRes = await cloudflareEmailProvider.send({
      event: "comment.replyNotice",
      payload: {},
      channelConfig: {
        from: "noreply@example.com",
        to: ["admin@example.com"],
        accountId: "acc_1",
        apiToken: "tok_1",
      },
      rendered: { subject: "New reply", html: "<p>Hi</p>", text: "Hi" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
      recipientOverride: "reader2@example.com",
    });

    expect(cfRestRes.ok).toBe(true);
    expect(cfRestBody.to).toBe("reader2@example.com");
  });

  test("dispatches audience=recipient event ONLY to recipientEmail, skips webhooks & legacy webhook, and honors custom template", async () => {
    const { sqlite, d1 } = setupDb();
    const now = "2026-12-18T10:00:00.000Z";
    // Legacy webhook configured in site_settings
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      )
      .run(
        "webhook.config",
        JSON.stringify({ url: "https://legacy.example/hook", secret: "" }),
        now,
      );

    // Webhook channel subscribed to "*"
    insertChannel(sqlite, {
      id: 1,
      name: "Admin Webhook",
      providerId: "webhook",
      events: ["*"],
      config: { url: "https://hooks.example/admin" },
    });
    // First email channel without custom template
    insertChannel(sqlite, {
      id: 2,
      name: "Default Email",
      providerId: "email-resend",
      events: ["*"],
      config: {
        apiKey: "re_default",
        from: "Rin <default@example.com>",
        to: ["admin@example.com"],
      },
    });
    // Second email channel WITH custom template for comment.replyNotice
    insertChannel(sqlite, {
      id: 3,
      name: "Reader Template Email",
      providerId: "email-resend",
      events: ["comment.created"],
      config: {
        apiKey: "re_custom",
        from: "Rin <replies@example.com>",
        to: ["owner@example.com"],
      },
      templates: {
        byEvent: {
          "comment.replyNotice": {
            subject: "Custom reply notice for {{title}}",
            body: "Hi reader, {{author}} replied: {{content}}",
          },
        },
      },
    });

    const requests: Array<{
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
    }) as typeof fetch;

    const notifier = createNotifier([
      {
        id: "comment.replyNotice",
        name: "Comment Reply Notice",
        audience: "recipient",
      },
    ]);

    await dispatchNotificationEvent(
      d1 as never,
      { SITE_ORIGIN: "https://blog.example" } as never,
      notifier,
      "comment.replyNotice",
      {
        recipientEmail: "visitor@example.com",
        idempotencyKey: "reply-notice-99",
        title: "Hello Post",
        author: "Alice",
        content: "Thanks for commenting!",
      },
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://api.resend.com/emails");
    expect(requests[0]!.headers.authorization).toBe("Bearer re_custom");
    expect(requests[0]!.headers["idempotency-key"]).toBe("reply-notice-99");
    expect(requests[0]!.body.to).toEqual(["visitor@example.com"]);
    expect(requests[0]!.body.subject).toBe("Custom reply notice for Hello Post");
    expect(requests[0]!.body.text).toBe("Hi reader, Alice replied: Thanks for commenting!");

    const ch3 = sqlite
      .prepare("SELECT last_sent_at, last_status FROM notification_channels WHERE id = 3")
      .get() as { last_sent_at: string | null; last_status: string | null };
    expect(ch3.last_sent_at).not.toBeNull();
  });

  test("dedupeAgainstAdminChannel skips delivery case-insensitively when recipient is an admin channel recipient", async () => {
    const { sqlite, d1 } = setupDb();
    insertChannel(sqlite, {
      id: 1,
      name: "Admin Email 1",
      providerId: "email-resend",
      events: ["*"],
      config: {
        apiKey: "re_1",
        from: "Rin <noreply@example.com>",
        to: ["Admin@Example.com"],
      },
    });
    insertChannel(sqlite, {
      id: 2,
      name: "Admin Email 2",
      providerId: "email-cloudflare",
      events: ["*"],
      config: {
        from: "noreply@example.com",
        to: ["second-admin@example.com"],
        accountId: "acc",
        apiToken: "tok",
      },
    });

    const sentTo: unknown[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentTo.push(body.to);
      return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
    }) as typeof fetch;

    const notifier = createNotifier([
      { id: "comment.replyNotice", name: "Reply Notice", audience: "recipient" },
    ]);

    // Matches channel 1 admin email (different case) -> skipped
    await dispatchNotificationEvent(d1 as never, {} as never, notifier, "comment.replyNotice", {
      recipientEmail: "admin@example.com",
      dedupeAgainstAdminChannel: true,
      content: "Self reply",
    });

    // Matches channel 2 admin email -> skipped
    await dispatchNotificationEvent(d1 as never, {} as never, notifier, "comment.replyNotice", {
      recipientEmail: "SECOND-ADMIN@EXAMPLE.COM",
      dedupeAgainstAdminChannel: true,
      content: "Second admin reply",
    });

    // Non-admin visitor -> delivered
    await dispatchNotificationEvent(d1 as never, {} as never, notifier, "comment.replyNotice", {
      recipientEmail: "visitor@example.com",
      dedupeAgainstAdminChannel: true,
      content: "Visitor reply",
    });

    expect(sentTo).toEqual([["visitor@example.com"]]);
  });

  test("recipient failure does not throw or overwrite channel last_status to error, and invalid email is ignored", async () => {
    const { sqlite, d1 } = setupDb();
    insertChannel(sqlite, {
      id: 1,
      name: "Admin Resend",
      providerId: "email-resend",
      events: ["*"],
      config: {
        apiKey: "re_1",
        from: "Rin <noreply@example.com>",
        to: ["admin@example.com"],
      },
      lastStatus: "ok",
      lastError: null,
    });

    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      return new Response("invalid recipient", { status: 422 });
    }) as unknown as typeof fetch;

    const notifier = createNotifier([
      { id: "comment.approvedNotice", name: "Approved Notice", audience: "recipient" },
    ]);

    // Invalid email -> silent skip, no fetch
    await dispatchNotificationEvent(d1 as never, {} as never, notifier, "comment.approvedNotice", {
      recipientEmail: "not-an-email",
    });
    expect(fetchCount).toBe(0);

    // Provider error -> does not throw and preserves last_status = "ok"
    await dispatchNotificationEvent(d1 as never, {} as never, notifier, "comment.approvedNotice", {
      recipientEmail: "bad-mailbox@example.com",
    });
    expect(fetchCount).toBe(1);

    const row = sqlite
      .prepare("SELECT last_status, last_error FROM notification_channels WHERE id = 1")
      .get() as { last_status: string | null; last_error: string | null };
    expect(row.last_status).toBe("ok");
    expect(row.last_error).toBeNull();
  });

  test("GET /v1/admin/notifications/meta exposes optInOnly and audience fields on events", async () => {
    const { sqlite, d1 } = setupDb();
    const now = "2026-12-18T10:00:00.000Z";
    const passHash = await hashPassword("admin-secret");
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', ?, 'admin', 'Admin', ?, ?)",
      )
      .run(passHash, now, now);

    const extraEventsPlugin = defineServerPlugin({
      id: "extra-events",
      inject: ["notifier"],
      apply(ctx) {
        const notifier = ctx.require("notifier");
        const d1e = notifier.registerEvent?.({
          id: "entry.published",
          name: "Entry Published",
          optInOnly: true,
        });
        if (d1e) ctx.onDispose(d1e);
        const d2e = notifier.registerEvent?.({
          id: "comment.replyNotice",
          name: "Comment Reply Notice",
          audience: "recipient",
        });
        if (d2e) ctx.onDispose(d2e);
      },
    });

    const app = createApiApp({
      plugins: [
        ...TEST_BUILTIN_PLUGINS,
        {
          id: "extra-events",
          defaultEnabled: true,
          manifest: {
            id: "extra-events",
            name: "Extra Events",
            description: "",
            defaultEnabled: true,
            slots: [],
            community: true,
          },
          load: () => extraEventsPlugin,
        },
      ],
    });
    const env = { DB: d1, JWT_SECRET: "test-secret" };

    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin-secret", mode: "cookie" }),
      }),
      env as never,
    );
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    const metaRes = await app.fetch(
      new Request("http://localhost/v1/admin/notifications/meta", { headers: { Cookie: cookie } }),
      env as never,
    );
    expect(metaRes.status).toBe(200);
    const meta = (await metaRes.json()) as {
      events: Array<{ id: string; optInOnly: boolean; audience: "admin" | "recipient" }>;
    };

    const ping = meta.events.find((e) => e.id === "test.ping");
    const published = meta.events.find((e) => e.id === "entry.published");
    const replyNotice = meta.events.find((e) => e.id === "comment.replyNotice");

    expect(ping).toMatchObject({ optInOnly: false, audience: "admin" });
    expect(published).toMatchObject({ optInOnly: true, audience: "admin" });
    expect(replyNotice).toMatchObject({ optInOnly: false, audience: "recipient" });
  });

  test("hybrid Cloudflare + Resend routes visitor emails to Resend and falls back on E_RECIPIENT_PLAN_RESTRICTED", async () => {
    const { sqlite, d1 } = setupDb();
    insertChannel(sqlite, {
      id: 1,
      name: "Admin CF Email",
      providerId: "email-cloudflare",
      events: ["*"],
      config: { from: "noreply@example.com", to: ["admin@example.com"] },
    });
    insertChannel(sqlite, {
      id: 2,
      name: "Visitor Resend",
      providerId: "email-resend",
      events: [],
      config: { apiKey: "re_visitor", from: "noreply@example.com", to: [] },
    });

    const sentUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      sentUrls.push(String(input));
      return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
    }) as typeof fetch;

    const cfCalls: unknown[] = [];
    const env = {
      MY_MAILER: {
        async send(msg: unknown) {
          cfCalls.push(msg);
          return { messageId: "cf_1" };
        },
      },
    };
    const notifier = createNotifier([
      { id: "comment.replyNotice", name: "Reply Notice", audience: "recipient" },
    ]);

    await dispatchNotificationEvent(d1 as never, env as never, notifier, "comment.replyNotice", {
      recipientEmail: "visitor@example.com",
      dedupeAgainstAdminChannel: true,
      content: "Hello visitor",
    });
    expect(cfCalls).toHaveLength(0);
    expect(sentUrls).toEqual(["https://api.resend.com/emails"]);

    // Explicitly bind comment.replyNotice to Cloudflare and verify automatic fallback on E_RECIPIENT_PLAN_RESTRICTED
    sqlite
      .prepare("UPDATE notification_channels SET events_json = ? WHERE id = 1")
      .run(JSON.stringify(["comment.replyNotice"]));
    const restrictedEnv = {
      MY_MAILER: {
        async send() {
          const err = new Error("Not verified") as Error & { code: string };
          err.code = "E_RECIPIENT_PLAN_RESTRICTED";
          throw err;
        },
      },
    };
    sentUrls.length = 0;
    await dispatchNotificationEvent(
      d1 as never,
      restrictedEnv as never,
      notifier,
      "comment.replyNotice",
      {
        recipientEmail: "visitor2@example.com",
        dedupeAgainstAdminChannel: true,
        content: "Fallback test",
      },
    );
    expect(sentUrls).toEqual(["https://api.resend.com/emails"]);
  });
});

describe("email channel deliveryScope filtering & validation", () => {
  test("admin dispatch skips recipient_only email channels while delivering to both and admin_only", async () => {
    const { sqlite, d1 } = setupDb();
    insertChannel(sqlite, {
      id: 1,
      name: "Default Both",
      providerId: "email-resend",
      events: ["*"],
      config: { apiKey: "re_both", from: "Rin <noreply@example.com>", to: ["both@example.com"] },
    });
    insertChannel(sqlite, {
      id: 2,
      name: "Admin Only",
      providerId: "email-resend",
      events: ["*"],
      config: {
        apiKey: "re_admin",
        from: "Rin <noreply@example.com>",
        to: ["admin-only@example.com"],
        deliveryScope: "admin_only",
      },
    });
    insertChannel(sqlite, {
      id: 3,
      name: "Recipient Only",
      providerId: "email-resend",
      events: ["*"],
      config: {
        apiKey: "re_reader",
        from: "Rin <noreply@example.com>",
        to: ["reader-only@example.com"],
        deliveryScope: "recipient_only",
      },
    });

    const deliveredTo: unknown[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { to?: unknown };
      deliveredTo.push(body.to);
      return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
    }) as typeof fetch;

    const notifier = createNotifier([{ id: "comment.created", name: "New Comment" }]);
    await dispatchNotificationEvent(d1 as never, {} as never, notifier, "comment.created", {
      title: "Post",
      author: "Visitor",
      content: "Hi",
    });

    expect(deliveredTo).toEqual([["both@example.com"], ["admin-only@example.com"]]);
  });

  test("recipient dispatch filters out admin_only channels, prefers recipient_only, and scopes admin dedupe correctly", async () => {
    const { sqlite, d1 } = setupDb();
    insertChannel(sqlite, {
      id: 1,
      name: "Admin Only Resend",
      providerId: "email-resend",
      events: ["comment.replyNotice"],
      config: {
        apiKey: "re_admin",
        from: "Rin <noreply@example.com>",
        to: ["admin-only@example.com"],
        deliveryScope: "admin_only",
      },
      templates: {
        byEvent: {
          "comment.replyNotice": { subject: "Should never send", body: "Blocked" },
        },
      },
    });
    insertChannel(sqlite, {
      id: 2,
      name: "Shared Both Resend",
      providerId: "email-resend",
      events: ["*"],
      config: {
        apiKey: "re_both",
        from: "Rin <noreply@example.com>",
        to: ["both@example.com"],
        deliveryScope: "both",
      },
    });
    insertChannel(sqlite, {
      id: 3,
      name: "Dedicated Recipient Resend",
      providerId: "email-resend",
      events: [],
      config: {
        apiKey: "re_reader",
        from: "Rin <noreply@example.com>",
        to: ["placeholder@example.com"],
        deliveryScope: "recipient_only",
      },
    });

    const rows = sqlite
      .prepare("SELECT * FROM notification_channels ORDER BY id ASC")
      .all() as never[];
    expect(orderRecipientEmailChannels(rows, "comment.replyNotice").map((r) => r.id)).toEqual([
      3, 2,
    ]);
    const adminEmails = collectAdminEmailAddresses(rows);
    expect(adminEmails.has("admin-only@example.com")).toBe(true);
    expect(adminEmails.has("both@example.com")).toBe(true);
    expect(adminEmails.has("placeholder@example.com")).toBe(false);

    const authHeaders: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      authHeaders.push(new Headers(init?.headers).get("authorization") ?? "");
      return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
    }) as typeof fetch;

    const notifier = createNotifier([
      { id: "comment.replyNotice", name: "Reply Notice", audience: "recipient" },
    ]);

    await dispatchNotificationEvent(d1 as never, {} as never, notifier, "comment.replyNotice", {
      recipientEmail: "visitor@example.com",
      dedupeAgainstAdminChannel: true,
      content: "Hello",
    });
    expect(authHeaders).toEqual(["Bearer re_reader"]);

    // When only admin_only channel exists, recipient dispatch sends nothing
    sqlite.prepare("DELETE FROM notification_channels WHERE id IN (2, 3)").run();
    authHeaders.length = 0;
    await dispatchNotificationEvent(d1 as never, {} as never, notifier, "comment.replyNotice", {
      recipientEmail: "visitor@example.com",
      content: "Should skip",
    });
    expect(authHeaders).toEqual([]);
  });

  test("API CRUD allows empty events for recipient_only, rejects invalid deliveryScope, and keeps default ['*'] for admin_only", async () => {
    const { sqlite, d1 } = setupDb();
    const now = "2026-12-19T14:00:00.000Z";
    const passHash = await hashPassword("admin-secret");
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', ?, 'admin', 'Admin', ?, ?)",
      )
      .run(passHash, now, now);

    const app = createApiApp({ plugins: [...TEST_BUILTIN_PLUGINS] });
    const env = { DB: d1, JWT_SECRET: "test-secret" };

    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin-secret", mode: "cookie" }),
      }),
      env as never,
    );
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    // Invalid deliveryScope rejected
    const badRes = await app.fetch(
      new Request("http://localhost/v1/admin/notifications/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "Bad Scope",
          providerId: "email-resend",
          enabled: true,
          events: [],
          config: { apiKey: "re_x", from: "noreply@example.com", deliveryScope: "invalid" },
        }),
      }),
      env as never,
    );
    expect(badRes.status).toBe(400);

    // recipient_only preserves empty events array on POST and PUT
    const createRes = await app.fetch(
      new Request("http://localhost/v1/admin/notifications/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "Reader Only",
          providerId: "email-resend",
          enabled: true,
          events: [],
          config: { apiKey: "re_x", from: "noreply@example.com", deliveryScope: "recipient_only" },
        }),
      }),
      env as never,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      item: { id: number; events: string[]; config: Record<string, unknown> };
    };
    expect(created.item.events).toEqual([]);
    expect(created.item.config.deliveryScope).toBe("recipient_only");

    const updateAdminOnlyRes = await app.fetch(
      new Request(`http://localhost/v1/admin/notifications/channels/${created.item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "Admin Only Now",
          providerId: "email-resend",
          enabled: true,
          events: [],
          config: {
            from: "noreply@example.com",
            to: ["a@example.com"],
            deliveryScope: "admin_only",
          },
        }),
      }),
      env as never,
    );
    expect(updateAdminOnlyRes.status).toBe(200);
    const updated = (await updateAdminOnlyRes.json()) as {
      item: { events: string[]; config: Record<string, unknown> };
    };
    expect(updated.item.events).toEqual(["*"]);
    expect(updated.item.config.deliveryScope).toBe("admin_only");
  });
});
