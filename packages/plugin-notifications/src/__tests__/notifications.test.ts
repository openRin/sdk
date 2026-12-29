import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { createApiApp } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { NOTIFICATIONS_MIGRATIONS } from "../migrations.ts";
import { cloudflareEmailProvider } from "../providers/cloudflare-email.ts";
import { resendEmailProvider } from "../providers/resend.ts";
import { webhookProvider } from "../providers/webhook.ts";
import { renderNotificationTemplate } from "../server/templates.ts";
import { sendWebhookRequest } from "../server/webhook.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-helpers.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function setupNotificationsDb() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  for (const mig of NOTIFICATIONS_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  return { sqlite, d1: createSqliteD1Mock(sqlite) };
}

describe("notifications template engine", () => {
  test("escapes HTML values, pairs html + text, uses eventDef hooks, and applies per-event overrides", () => {
    const eventDef = {
      id: "alert.created",
      name: "Alert Created",
      defaultTemplate: {
        subject: "[{{siteName}}] Default Alert: {{title}}",
        body: "{{author}}: {{content}}",
      },
      extractVars: (payload: Record<string, unknown>) => {
        const item = (payload.item as Record<string, unknown> | undefined) ?? {};
        return {
          title: String(item.title ?? ""),
          author: String(item.author ?? ""),
          content: String(item.body ?? ""),
        };
      },
    };
    const rendered = renderNotificationTemplate({
      event: "alert.created",
      payload: {
        item: { title: "Disk Full", author: "Alice <script>", body: "Hi & welcome!" },
      },
      templates: {
        default: { subject: "[{{siteName}}] Default", body: "Default: {{content}}" },
        byEvent: {
          "alert.created": {
            subject: "[{{siteName}}] Alert by {{author}}",
            body: "Author={{author}}\nBody={{content}}",
          },
        },
      },
      siteName: "Rin <Site>",
      siteOrigin: "https://site.example",
      category: "email",
      eventDef,
    });

    expect(rendered.subject).toBe("[Rin <Site>] Alert by Alice <script>");
    expect(rendered.text).toBe("Author=Alice <script>\nBody=Hi & welcome!");
    expect(rendered.html).toContain("Alice &lt;script&gt;");
    expect(rendered.html).toContain("Hi &amp; welcome!");
    expect(rendered.html).not.toContain("<script>");

    const defaultRendered = renderNotificationTemplate({
      event: "alert.created",
      payload: {
        item: { title: "Disk Full", author: "Bob", body: "Check disk" },
      },
      templates: {},
      siteName: "Rin",
      siteOrigin: "https://site.example",
      category: "email",
      eventDef,
    });
    expect(defaultRendered.subject).toBe("[Rin] Default Alert: Disk Full");
    expect(defaultRendered.text).toBe("Bob: Check disk");

    const webhookRendered = renderNotificationTemplate({
      event: "test.ping",
      payload: { message: 'hello "world"' },
      templates: {
        default: { body: '{"msg":"{{content}}"}' },
      },
      siteName: "Rin",
      siteOrigin: "https://site.example",
      category: "webhook",
    });
    expect(JSON.parse(webhookRendered.jsonBody!)).toEqual({ msg: 'hello "world"' });
  });
});

describe("notifications built-in providers", () => {
  test("webhookProvider signs payload, sends custom headers, and enforces SSRF and redirect guards", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = "";
    let capturedRedirect: RequestRedirect | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      capturedBody = String(init?.body ?? "");
      capturedRedirect = init?.redirect;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const { d1 } = setupNotificationsDb();
    const res = await webhookProvider.send({
      event: "test.ping",
      payload: { message: "hi" },
      channelConfig: {
        url: "https://hooks.example.com/rin",
        secret: "my-secret",
        headersJson: '{"X-Custom":"val-1"}',
      },
      rendered: { subject: "s", html: "<p>hi</p>", text: "hi" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });

    expect(res.ok).toBe(true);
    expect(capturedUrl).toBe("https://hooks.example.com/rin");
    expect(capturedRedirect).toBe("manual");
    expect(capturedHeaders["x-rin-event"]).toBe("test.ping");
    expect(capturedHeaders["x-rin-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(capturedHeaders["x-custom"]).toBe("val-1");
    expect(JSON.parse(capturedBody).event).toBe("test.ping");

    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response("should not be called", { status: 200 });
    }) as unknown as typeof fetch;

    const blockedUrls = [
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:8080/hook",
      "http://192.168.1.50:9000/hook",
      "http://10.0.0.1/hook",
      "http://[::1]/hook",
      "http://[::ffff:169.254.169.254]/hook",
      "http://localhost/hook",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://2130706433/hook",
      "http://0x7f000001/hook",
    ];
    for (const blockedUrl of blockedUrls) {
      const blockedRes = await webhookProvider.send({
        event: "test.ping",
        payload: { message: "blocked" },
        channelConfig: { url: blockedUrl },
        rendered: { subject: "s", html: "<p>blocked</p>", text: "blocked" },
        env: {},
        db: d1 as never,
        siteName: "Rin",
        siteOrigin: "https://blog.example",
      });
      expect(blockedRes.ok).toBe(false);
      expect(blockedRes.error).toBe("Webhook URL host is not allowed");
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
    const redirectRes = await webhookProvider.send({
      event: "test.ping",
      payload: { message: "redirect" },
      channelConfig: { url: "https://hooks.example.com/redirect" },
      rendered: { subject: "s", html: "<p>redirect</p>", text: "redirect" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });
    expect(redirectRes.ok).toBe(false);
    expect(redirectRes.error).toContain("redirect");

    let errCanceled = false;
    globalThis.fetch = (async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(10 * 1024).fill(65));
          controller.enqueue(new Uint8Array(10 * 1024).fill(66));
        },
        cancel() {
          errCanceled = true;
        },
      });
      return new Response(body, { status: 502 });
    }) as unknown as typeof fetch;
    const errRes = await webhookProvider.send({
      event: "test.ping",
      payload: { message: "err" },
      channelConfig: { url: "https://hooks.example.com/err" },
      rendered: { subject: "s", html: "<p>err</p>", text: "err" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });
    expect(errRes).toEqual({ ok: false, status: 502, error: "HTTP 502" });
    expect(errCanceled).toBe(true);
  });

  test("resendEmailProvider sends multi-recipient email via Resend API", async () => {
    let authHeader = "";
    let sentBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      authHeader = new Headers(init?.headers).get("authorization") ?? "";
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
    }) as typeof fetch;

    const { d1 } = setupNotificationsDb();
    const res = await resendEmailProvider.send({
      event: "comment.created",
      payload: {},
      channelConfig: {
        apiKey: "re_test_key",
        from: "Rin <noreply@example.com>",
        to: ["a@example.com", "b@example.com"],
        replyTo: "reply@example.com",
      },
      rendered: { subject: "Subj", html: "<p>Body</p>", text: "Body" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });

    expect(res.ok).toBe(true);
    expect(authHeader).toBe("Bearer re_test_key");
    expect(sentBody.to).toEqual(["a@example.com", "b@example.com"]);
    expect(sentBody.reply_to).toBe("reply@example.com");
    expect(sentBody.text).toBe("Body");
    expect(sentBody.html).toBe("<p>Body</p>");
  });

  test("cloudflareEmailProvider uses native SendEmail binding when bound, else REST API", async () => {
    const { d1 } = setupNotificationsDb();
    const sentViaBinding: unknown[] = [];
    const mockEmailBinding = {
      async send(msg: unknown) {
        sentViaBinding.push(msg);
        return { messageId: "m1" };
      },
    };

    const bindingRes = await cloudflareEmailProvider.send({
      event: "entry.published",
      payload: {},
      channelConfig: {
        from: "noreply@example.com",
        fromName: "Rin",
        to: ["one@example.com", "two@example.com"],
        replyTo: "reply@example.com",
      },
      rendered: { subject: "New post", html: "<p>Hello</p>", text: "Hello" },
      env: { EMAIL: mockEmailBinding },
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });
    expect(bindingRes.ok).toBe(true);
    expect(sentViaBinding.length).toBe(1);
    expect((sentViaBinding[0] as { from: unknown }).from).toEqual({
      name: "Rin",
      email: "noreply@example.com",
    });

    let restUrl = "";
    let restBody: Record<string, unknown> = {};
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      restUrl = String(input);
      restBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as typeof fetch;

    const restRes = await cloudflareEmailProvider.send({
      event: "entry.published",
      payload: {},
      channelConfig: {
        from: "noreply@example.com",
        fromName: "Rin",
        to: ["one@example.com"],
        accountId: "acc_123",
        apiToken: "cf_tok_123",
      },
      rendered: { subject: "New post", html: "<p>Hello</p>", text: "Hello" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });
    expect(restRes.ok).toBe(true);
    expect(restUrl).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acc_123/email/sending/send",
    );
    expect(restBody.from).toEqual({ address: "noreply@example.com", name: "Rin" });
  });

  test("cloudflareEmailProvider auto-discovers arbitrary send_email binding names, ignores TASK_QUEUE, and surfaces error codes", async () => {
    const { d1 } = setupNotificationsDb();
    const sent: unknown[] = [];
    const customMailer = {
      async send(msg: unknown) {
        sent.push(msg);
        return { messageId: "m-custom" };
      },
    };
    const minimalQueue = {
      async send() {
        return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
      },
    };

    expect(
      cloudflareEmailProvider.getRuntimeStatus?.({ TASK_QUEUE: minimalQueue } as never),
    ).toEqual({ available: true, detail: "REST API" });
    expect(
      cloudflareEmailProvider.getRuntimeStatus?.({
        TASK_QUEUE: minimalQueue,
        MY_MAILER: customMailer,
      } as never),
    ).toEqual({ available: true, detail: "send_email (MY_MAILER)" });

    const okRes = await cloudflareEmailProvider.send({
      event: "test.ping",
      payload: {},
      channelConfig: { from: "noreply@example.com", to: ["admin@example.com"] },
      rendered: { subject: "Ping", html: "<p>Ping</p>", text: "Ping" },
      env: { TASK_QUEUE: minimalQueue, MY_MAILER: customMailer },
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });
    expect(okRes.ok).toBe(true);
    expect(sent).toHaveLength(1);

    const restrictedMailer = {
      async send() {
        const err = new Error("Destination address is not verified") as Error & { code: string };
        err.code = "E_RECIPIENT_PLAN_RESTRICTED";
        throw err;
      },
    };
    const errRes = await cloudflareEmailProvider.send({
      event: "test.ping",
      payload: {},
      channelConfig: { from: "noreply@example.com", to: ["visitor@example.com"] },
      rendered: { subject: "Ping", html: "<p>Ping</p>", text: "Ping" },
      env: { MY_MAILER: restrictedMailer },
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toBe("[E_RECIPIENT_PLAN_RESTRICTED] Destination address is not verified");
  });
});

describe("notifications admin CRUD, extensibility, and queue dispatch", () => {
  test("supports CRUD with secret masking, third-party providers, and queue dispatch", async () => {
    const { sqlite, d1 } = setupNotificationsDb();
    const queue = createMockTaskQueue();
    const now = "2026-12-17T10:00:00.000Z";
    const passHash = await hashPassword("admin-secret");
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', ?, 'admin', 'Admin', ?, ?)",
      )
      .run(passHash, now, now);

    const customDispatched: Array<{ event: string; text: string }> = [];
    const customPlugin = defineServerPlugin({
      id: "custom-tg",
      inject: ["notifier"],
      apply(ctx) {
        const notifier = ctx.require("notifier");
        const d1p = notifier.registerProvider?.({
          id: "telegram-custom",
          name: "Telegram",
          category: "chat",
          configSchema: [{ key: "chatId", label: "Chat ID", type: "string", required: true }],
          async send(sendCtx) {
            customDispatched.push({ event: sendCtx.event, text: sendCtx.rendered.text });
            return { ok: true };
          },
        });
        if (d1p) ctx.onDispose(d1p);
        const d1e = notifier.registerEvent?.({
          id: "custom.alert",
          name: "Custom Alert",
          samplePayload: { message: "Custom ping" },
          defaultTemplates: {
            "zh-CN": {
              subject: "[{{siteName}}] 自定义告警",
              body: "内容：{{content}}\n时间：{{timestamp}}",
            },
            "zh-TW": {
              subject: "[{{siteName}}] 自訂告警",
              body: "內容：{{content}}\n時間：{{timestamp}}",
            },
            ja: {
              subject: "[{{siteName}}] カスタムアラート",
              body: "内容：{{content}}\n時刻：{{timestamp}}",
            },
            en: {
              subject: "[{{siteName}}] Custom Alert",
              body: "Content: {{content}}\nTime: {{timestamp}}",
            },
          },
        });
        if (d1e) ctx.onDispose(d1e);
      },
    });

    const app = createApiApp({
      plugins: [
        ...TEST_BUILTIN_PLUGINS,
        {
          id: "custom-tg",
          defaultEnabled: true,
          manifest: {
            id: "custom-tg",
            name: "Custom TG",
            description: "",
            defaultEnabled: true,
            slots: [],
            community: true,
          },
          load: () => customPlugin,
        },
      ],
    });
    const env = {
      DB: d1,
      JWT_SECRET: "test-secret",
      TASK_QUEUE: queue.binding,
      SITE_ORIGIN: "https://blog.example",
    };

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
    const metaJson = (await metaRes.json()) as {
      providers: Array<{ id: string }>;
      events: Array<{
        id: string;
        defaultTemplate?: { subject: string; body: string };
        defaultTemplates?: Record<string, { subject: string; body: string }>;
      }>;
    };
    expect(metaJson.providers.map((p) => p.id)).toEqual(
      expect.arrayContaining(["webhook", "email-resend", "email-cloudflare", "telegram-custom"]),
    );
    expect(metaJson.events.map((e) => e.id)).toEqual(
      expect.arrayContaining(["test.ping", "custom.alert"]),
    );
    const testPingMeta = metaJson.events.find((e) => e.id === "test.ping");
    expect(testPingMeta?.defaultTemplate?.subject).toBe("[{{siteName}}] 测试通知");
    expect(testPingMeta?.defaultTemplates?.en?.subject).toBe("[{{siteName}}] Test Notification");
    const customAlertMeta = metaJson.events.find((e) => e.id === "custom.alert");
    expect(customAlertMeta?.defaultTemplate?.subject).toBe("[{{siteName}}] 自定义告警");
    expect(customAlertMeta?.defaultTemplates?.en?.subject).toBe("[{{siteName}}] Custom Alert");

    const createRes = await app.fetch(
      new Request("http://localhost/v1/admin/notifications/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "My Resend",
          providerId: "email-resend",
          enabled: true,
          events: ["comment.created"],
          config: {
            apiKey: "re_secret_123",
            from: "Rin <noreply@example.com>",
            to: ["a@example.com", "b@example.com"],
          },
          templates: {},
        }),
      }),
      env as never,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      item: { id: number; config: Record<string, unknown>; setSecrets: string[] };
    };
    expect(created.item.config.apiKey).toBe("");
    expect(created.item.setSecrets).toEqual(["apiKey"]);

    // Update without resending secret should preserve existing apiKey in DB
    const updateRes = await app.fetch(
      new Request(`http://localhost/v1/admin/notifications/channels/${created.item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "My Resend Updated",
          providerId: "email-resend",
          enabled: true,
          events: ["comment.created", "comment.replied"],
          config: {
            apiKey: "",
            from: "Rin <noreply@example.com>",
            to: ["a@example.com", "b@example.com"],
          },
          templates: {},
        }),
      }),
      env as never,
    );
    expect(updateRes.status).toBe(200);
    const storedRow = sqlite
      .prepare("SELECT config_json FROM notification_channels WHERE id = ?")
      .get(created.item.id) as { config_json: string };
    expect(JSON.parse(storedRow.config_json).apiKey).toBe("re_secret_123");

    // Test Resend delivery via /test endpoint
    let sentResend = false;
    globalThis.fetch = (async () => {
      sentResend = true;
      return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
    }) as unknown as typeof fetch;

    const testRes = await app.fetch(
      new Request(`http://localhost/v1/admin/notifications/channels/${created.item.id}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ event: "comment.created" }),
      }),
      env as never,
    );
    expect(testRes.status).toBe(200);
    expect(sentResend).toBe(true);

    // Queue dispatch for entry.published -> hits custom-tg if subscribed
    await app.fetch(
      new Request("http://localhost/v1/admin/notifications/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "TG Alert",
          providerId: "telegram-custom",
          enabled: true,
          events: ["entry.published"],
          config: { chatId: "123" },
          templates: {},
        }),
      }),
      env as never,
    );
    await queue.binding.send({
      type: "notifications:dispatch",
      data: {
        event: "entry.published",
        payload: { entryId: 10, slug: "my-post", title: "My Post", type: "post" },
      },
    });
    await drainMockTaskQueue(queue, env as never);
    // Configure explicit site timezone and verify queue dispatch uses localized template + timezone
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
      )
      .run(
        "i18n.config",
        JSON.stringify({
          defaultLocale: "ja",
          enabledLocales: ["ja", "en"],
          showUntranslatedInList: true,
          timezone: "Asia/Tokyo",
        }),
        now,
      );

    // Note: customPlugin was registered on app, while drainMockTaskQueue uses TEST_BUILTIN_PLUGINS;
    // verify builtin Resend also processes comment.replied via drainMockTaskQueue:
    sentResend = false;
    let resendPayload: { subject?: string; text?: string } = {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sentResend = true;
      resendPayload = JSON.parse(String(init?.body ?? "{}")) as {
        subject?: string;
        text?: string;
      };
      return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
    }) as unknown as typeof fetch;

    await queue.binding.send({
      type: "notifications:dispatch",
      data: {
        event: "comment.replied",
        payload: { entrySlug: "hello", comment: { authorName: "Bob", content: "Reply!" } },
      },
    });
    await drainMockTaskQueue(queue, env as never);
    expect(sentResend).toBe(true);
    expect(resendPayload.text).toContain("(UTC+9)");
    expect(resendPayload.text).toContain("時刻：");
    expect(customDispatched.length).toBe(0);

    // Verify siteOrigin fallback when env.SITE_ORIGIN is unset:
    // 1) Queue dispatch falls back to data.siteOrigin
    const envNoOrigin = {
      DB: d1,
      JWT_SECRET: "test-secret",
      TASK_QUEUE: queue.binding,
    };
    let capturedHtml = "";
    let capturedText = "";
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { html?: string; text?: string };
      capturedHtml = body.html ?? "";
      capturedText = body.text ?? "";
      return new Response(JSON.stringify({ id: "re_fallback" }), { status: 200 });
    }) as unknown as typeof fetch;

    await queue.binding.send({
      type: "notifications:dispatch",
      data: {
        event: "comment.replied",
        siteOrigin: "https://fallback.example/",
        payload: { url: "/posts/demo#c1", content: "Hello!" },
      },
    });
    await drainMockTaskQueue(queue, envNoOrigin as never);
    expect(capturedText).toContain("https://fallback.example/posts/demo#c1");
    expect(capturedHtml).toContain(
      '<a href="https://fallback.example/posts/demo#c1" target="_blank" rel="noopener noreferrer"',
    );

    // 2) Admin /test endpoint falls back to request URL origin when env.SITE_ORIGIN is empty
    capturedHtml = "";
    capturedText = "";
    const testFallbackRes = await app.fetch(
      new Request(
        `https://admin.fallback.example/v1/admin/notifications/channels/${created.item.id}/test`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ event: "comment.created" }),
        },
      ),
      envNoOrigin as never,
    );
    expect(testFallbackRes.status).toBe(200);
    expect(capturedText).toContain("https://admin.fallback.example");
    expect(capturedHtml).toContain('<a href="https://admin.fallback.example"');
  });

  test("GET /meta omits Cloudflare Email REST fallback fields when send_email binding is attached", async () => {
    const { sqlite, d1 } = setupNotificationsDb();
    const queue = createMockTaskQueue();
    const now = "2026-12-19T14:00:00.000Z";
    const passHash = await hashPassword("admin-secret");
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', ?, 'admin', 'Admin', ?, ?)",
      )
      .run(passHash, now, now);

    const app = createApiApp({ plugins: [...TEST_BUILTIN_PLUGINS] });
    const baseEnv = {
      DB: d1,
      JWT_SECRET: "test-secret",
      TASK_QUEUE: queue.binding,
      SITE_ORIGIN: "https://blog.example",
    };

    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin-secret", mode: "cookie" }),
      }),
      baseEnv as never,
    );
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    const unboundMetaRes = await app.fetch(
      new Request("http://localhost/v1/admin/notifications/meta", { headers: { Cookie: cookie } }),
      baseEnv as never,
    );
    expect(unboundMetaRes.status).toBe(200);
    const unboundMeta = (await unboundMetaRes.json()) as {
      providers: Array<{
        id: string;
        configSchema: Array<{ key: string }>;
        runtimeStatus: { available: boolean; detail?: string };
      }>;
    };
    const unboundCf = unboundMeta.providers.find((p) => p.id === "email-cloudflare");
    const unboundKeys = unboundCf?.configSchema.map((f) => f.key) ?? [];
    expect(unboundKeys).toContain("accountId");
    expect(unboundKeys).toContain("apiToken");
    expect(unboundCf?.runtimeStatus).toEqual({ available: true, detail: "REST API" });

    const boundEnv = {
      ...baseEnv,
      MY_MAILER: {
        async send() {
          return { messageId: "m-meta" };
        },
      },
    };
    const boundMetaRes = await app.fetch(
      new Request("http://localhost/v1/admin/notifications/meta", { headers: { Cookie: cookie } }),
      boundEnv as never,
    );
    expect(boundMetaRes.status).toBe(200);
    const boundMeta = (await boundMetaRes.json()) as typeof unboundMeta;
    const boundCf = boundMeta.providers.find((p) => p.id === "email-cloudflare");
    const boundKeys = boundCf?.configSchema.map((f) => f.key) ?? [];
    expect(boundKeys).not.toContain("accountId");
    expect(boundKeys).not.toContain("apiToken");
    expect(boundKeys).toEqual(["from", "fromName", "to", "replyTo"]);
    expect(boundCf?.runtimeStatus).toEqual({
      available: true,
      detail: "send_email (MY_MAILER)",
    });

    // Full static configSchema still retains apiToken for secret masking/preservation
    expect(cloudflareEmailProvider.configSchema.map((f) => f.key)).toContain("apiToken");
  });

  test("email providers reject 3xx redirects and cap oversized error response streams", async () => {
    const originalFetch = globalThis.fetch;
    const { resendEmailProvider } = await import("../providers/resend.ts");
    const seen: { redirect?: RequestRedirect; canceled: boolean } = { canceled: false };

    const makeStreamRes = (status: number, bytes: number) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(bytes));
            controller.enqueue(new Uint8Array(bytes));
          },
          cancel() {
            seen.canceled = true;
          },
        }),
        { status },
      );

    try {
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        seen.redirect = init?.redirect;
        return makeStreamRes(302, 16);
      }) as typeof fetch;

      const cfRedirect = await cloudflareEmailProvider.send({
        event: "test.ping",
        payload: {},
        channelConfig: {
          from: "a@example.com",
          to: ["b@example.com"],
          accountId: "acc1",
          apiToken: "tok1",
        },
        rendered: { subject: "s", html: "<p>h</p>", text: "t" },
        env: {},
        db: {} as never,
        siteName: "Rin",
        siteOrigin: "https://example.com",
      });
      expect(cfRedirect.ok).toBe(false);
      expect(cfRedirect.status).toBe(302);
      expect(seen.redirect).toBe("manual");
      expect(seen.canceled).toBe(true);

      const resendSeen: { redirect?: RequestRedirect } = {};
      seen.canceled = false;
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        resendSeen.redirect = init?.redirect;
        return makeStreamRes(500, 12 * 1024);
      }) as typeof fetch;

      const resendOversize = await resendEmailProvider.send({
        event: "test.ping",
        payload: {},
        channelConfig: { apiKey: "re_test", from: "a@example.com", to: ["b@example.com"] },
        rendered: { subject: "s", html: "<p>h</p>", text: "t" },
        env: {},
        db: {} as never,
        siteName: "Rin",
        siteOrigin: "https://example.com",
      });
      expect(resendOversize.ok).toBe(false);
      expect(resendOversize.status).toBe(500);
      expect(resendSeen.redirect).toBe("manual");
      expect(seen.canceled).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("webhookProvider and sendWebhookRequest ignore reserved headers case-insensitively", async () => {
    const capturedCalls: Array<Record<string, string>> = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedCalls.push(Object.fromEntries(new Headers(init?.headers).entries()));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const { d1 } = setupNotificationsDb();
    const providerRes = await webhookProvider.send({
      event: "entry.published",
      payload: { id: 1 },
      channelConfig: {
        url: "https://hooks.example.com/rin",
        secret: "top-secret",
        headersJson: JSON.stringify({
          "content-type": "text/plain",
          "X-RIN-EVENT": "spoofed.event",
          "user-agent": "EvilBot/9.9",
          "x-rin-signature": "sha256=deadbeef",
          "X-Custom-Allowed": "keep-me",
        }),
      },
      rendered: { subject: "s", html: "<p>hi</p>", text: "hi" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });
    expect(providerRes.ok).toBe(true);

    const directRes = await sendWebhookRequest({
      url: "https://hooks.example.com/rin",
      event: "comment.created",
      body: '{"ok":true}',
      secret: "direct-secret",
      extraHeaders: {
        "CONTENT-TYPE": "application/xml",
        "x-rin-event": "spoofed.direct",
        "User-Agent": "SpoofAgent",
        "X-Rin-Signature": "sha256=0000",
        "X-Trace": "trace-123",
      },
    });
    expect(directRes.ok).toBe(true);

    expect(capturedCalls).toHaveLength(2);
    const [first, second] = capturedCalls as [Record<string, string>, Record<string, string>];
    expect(first["content-type"]).toBe("application/json");
    expect(first["x-rin-event"]).toBe("entry.published");
    expect(first["user-agent"]).toBe("Rin-Webhook/1.0");
    expect(first["x-rin-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(first["x-rin-signature"]).not.toBe("sha256=deadbeef");
    expect(first["x-custom-allowed"]).toBe("keep-me");

    expect(second["content-type"]).toBe("application/json");
    expect(second["x-rin-event"]).toBe("comment.created");
    expect(second["user-agent"]).toBe("Rin-Webhook/1.0");
    expect(second["x-rin-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(second["x-rin-signature"]).not.toBe("sha256=0000");
    expect(second["x-trace"]).toBe("trace-123");
  });
});
