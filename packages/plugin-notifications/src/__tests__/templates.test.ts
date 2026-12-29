import { describe, expect, test } from "bun:test";
import type { NotificationEventDefinition } from "@openrin/plugin-kernel/server";
import { BUILTIN_NOTIFICATION_EVENTS } from "../server/events.ts";
import { linkifyPlainTextToHtml } from "../server/linkify.ts";
import {
  formatNotificationTimestamp,
  renderNotificationTemplate,
  resolveBuiltinEventTemplate,
} from "../server/templates.ts";

describe("formatNotificationTimestamp", () => {
  const fixedIso = "2026-12-18T07:28:04.000Z";

  test("formats timestamps using locale default timezones cleanly without US AM/PM", () => {
    expect(formatNotificationTimestamp(fixedIso, "zh-CN")).toBe("2026-12-18 15:28:04 (UTC+8)");
    expect(formatNotificationTimestamp(fixedIso, "zh-TW")).toBe("2026-12-18 15:28:04 (UTC+8)");
    expect(formatNotificationTimestamp(fixedIso, "ja")).toBe("2026-12-18 16:28:04 (UTC+9)");
    expect(formatNotificationTimestamp(fixedIso, "en")).toBe("2026-12-18 07:28:04 (UTC)");
  });

  test("respects explicit timezone override and falls back cleanly on invalid timezone", () => {
    expect(formatNotificationTimestamp(fixedIso, "zh-CN", "Asia/Tokyo")).toBe(
      "2026-12-18 16:28:04 (UTC+9)",
    );
    expect(formatNotificationTimestamp(fixedIso, "zh-CN", "America/New_York")).toBe(
      "2026-12-18 02:28:04 (UTC-5)",
    );
    expect(formatNotificationTimestamp(fixedIso, "en", "Asia/Shanghai")).toBe(
      "2026-12-18 15:28:04 (UTC+8)",
    );
    // Invalid timezone falls back to locale default (Asia/Shanghai for zh-CN)
    expect(formatNotificationTimestamp(fixedIso, "zh-CN", "Not/A_Zone")).toBe(
      "2026-12-18 15:28:04 (UTC+8)",
    );
    expect(formatNotificationTimestamp(fixedIso, "en", "Not/A_Zone")).toBe(
      "2026-12-18 07:28:04 (UTC)",
    );
  });
});

describe("localized defaultTemplates resolution and precedence", () => {
  const fixedIso = "2026-12-18T07:28:04.000Z";
  const localizedEvent: NotificationEventDefinition = {
    id: "comment.pending",
    name: "Pending Comment",
    defaultTemplate: {
      subject: "[{{siteName}}] Fallback Pending: {{title}}",
      body: "Fallback body by {{author}} at {{timestamp}}",
    },
    defaultTemplates: {
      "zh-CN": {
        subject: "[{{siteName}}] 待审核评论：{{title}}",
        body: "{{author}} 提交了一条待审核评论：\n{{content}}\n时间：{{timestamp}}",
      },
      "zh-TW": {
        subject: "[{{siteName}}] 待審核留言：{{title}}",
        body: "{{author}} 提交了一則待審核留言：\n{{content}}\n時間：{{timestamp}}",
      },
      ja: {
        subject: "[{{siteName}}] 承認待ちコメント: {{title}}",
        body: "{{author}} さんから承認待ちコメントがあります:\n{{content}}\n時刻: {{timestamp}}",
      },
      en: {
        subject: "[{{siteName}}] Pending comment on {{title}}",
        body: "{{author}} submitted a comment awaiting moderation:\n{{content}}\nTime: {{timestamp}}",
      },
    },
    extractVars: (payload, ctx) => ({
      title: String(payload.postTitle ?? ""),
      author: String(payload.author ?? ""),
      content: String(payload.content ?? ""),
      metaCheck: `${ctx.locale ?? ""}|${ctx.timezone ?? ""}`,
    }),
  };

  test("resolves localized defaultTemplates per locale and passes locale/timezone to extractVars", () => {
    const zhCn = renderNotificationTemplate({
      event: "comment.pending",
      payload: { postTitle: "Hello", author: "Alice", content: "Nice post" },
      siteName: "MyBlog",
      siteOrigin: "https://blog.example",
      locale: "zh-CN",
      timestamp: fixedIso,
      eventDef: localizedEvent,
    });
    expect(zhCn.subject).toBe("[MyBlog] 待审核评论：Hello");
    expect(zhCn.text).toContain("Alice 提交了一条待审核评论：");
    expect(zhCn.text).toContain("时间：2026-12-18 15:28:04 (UTC+8)");

    const zhTw = renderNotificationTemplate({
      event: "comment.pending",
      payload: { postTitle: "Hello", author: "Alice", content: "Nice post" },
      siteName: "MyBlog",
      siteOrigin: "https://blog.example",
      locale: "zh-TW",
      timestamp: fixedIso,
      eventDef: localizedEvent,
    });
    expect(zhTw.subject).toBe("[MyBlog] 待審核留言：Hello");
    expect(zhTw.text).toContain("時間：2026-12-18 15:28:04 (UTC+8)");

    const ja = renderNotificationTemplate({
      event: "comment.pending",
      payload: { postTitle: "Hello", author: "Alice", content: "Nice post" },
      siteName: "MyBlog",
      siteOrigin: "https://blog.example",
      locale: "ja",
      timestamp: fixedIso,
      eventDef: localizedEvent,
    });
    expect(ja.subject).toBe("[MyBlog] 承認待ちコメント: Hello");
    expect(ja.text).toContain("時刻: 2026-12-18 16:28:04 (UTC+9)");

    const en = renderNotificationTemplate({
      event: "comment.pending",
      payload: { postTitle: "Hello", author: "Alice", content: "Nice post" },
      siteName: "MyBlog",
      siteOrigin: "https://blog.example",
      locale: "en",
      timezone: "Asia/Shanghai",
      timestamp: fixedIso,
      eventDef: localizedEvent,
      templates: {
        byEvent: {
          "comment.pending": {
            body: "{{metaCheck}}|{{timestamp}}|{{timestampIso}}",
          },
        },
      },
    });
    expect(en.subject).toBe("[MyBlog] Pending comment on Hello");
    expect(en.text).toBe(`en|Asia/Shanghai|2026-12-18 15:28:04 (UTC+8)|${fixedIso}`);
  });

  test("honors template precedence: byEvent > channel default > event defaultTemplates > event defaultTemplate > localized generic", () => {
    // 1) Channel default overrides event defaultTemplates only when configured
    const withChannelDefault = renderNotificationTemplate({
      event: "comment.pending",
      payload: { postTitle: "Hello", author: "Alice", content: "Body" },
      siteName: "Rin",
      siteOrigin: "https://blog.example",
      locale: "zh-CN",
      timestamp: fixedIso,
      eventDef: localizedEvent,
      templates: {
        default: { subject: "Custom Global Subject", body: "Custom Global Body" },
      },
    });
    expect(withChannelDefault.subject).toBe("Custom Global Subject");
    expect(withChannelDefault.text).toBe("Custom Global Body");

    // 2) Channel byEvent overrides channel default
    const withByEvent = renderNotificationTemplate({
      event: "comment.pending",
      payload: { postTitle: "Hello", author: "Alice", content: "Body" },
      siteName: "Rin",
      siteOrigin: "https://blog.example",
      locale: "zh-CN",
      timestamp: fixedIso,
      eventDef: localizedEvent,
      templates: {
        default: { subject: "Custom Global Subject", body: "Custom Global Body" },
        byEvent: {
          "comment.pending": { subject: "Specific Subject", body: "Specific Body" },
        },
      },
    });
    expect(withByEvent.subject).toBe("Specific Subject");
    expect(withByEvent.text).toBe("Specific Body");

    // 3) Event with only defaultTemplate uses defaultTemplate
    const legacyEvent: NotificationEventDefinition = {
      id: "legacy.event",
      name: "Legacy",
      defaultTemplate: { subject: "Legacy {{title}}", body: "Legacy {{content}}" },
    };
    expect(resolveBuiltinEventTemplate("legacy.event", legacyEvent, "zh-CN")).toEqual({
      subject: "Legacy {{title}}",
      body: "Legacy {{content}}",
    });

    // 4) Generic fallback is localized (never English "Time:" on zh-CN)
    const genericZh = renderNotificationTemplate({
      event: "unknown.event",
      payload: { title: "通知标题", content: "测试内容", url: "https://blog.example/1" },
      siteName: "Rin",
      siteOrigin: "https://blog.example",
      locale: "zh-CN",
      timestamp: fixedIso,
    });
    expect(genericZh.subject).toBe("[Rin] 通知标题");
    expect(genericZh.text).toContain("查看详情：https://blog.example/1");
    expect(genericZh.text).toContain("时间：2026-12-18 15:28:04 (UTC+8)");
    expect(genericZh.text).not.toContain("Time:");
  });

  test("test.ping has localized defaultTemplates and webhook JSON keeps ISO-8601 timestamp", () => {
    const testPingDef = BUILTIN_NOTIFICATION_EVENTS.find((e) => e.id === "test.ping")!;
    const rendered = renderNotificationTemplate({
      event: "test.ping",
      payload: { message: "Ping!" },
      siteName: "Rin",
      siteOrigin: "https://blog.example",
      locale: "zh-CN",
      timestamp: fixedIso,
      category: "webhook",
      eventDef: testPingDef,
    });
    expect(rendered.subject).toBe("[Rin] 测试通知");
    expect(rendered.text).toBe("Ping!\n\n发送时间：2026-12-18 15:28:04 (UTC+8)");
    const parsedJson = JSON.parse(rendered.jsonBody!) as {
      event: string;
      timestamp: string;
      subject: string;
      text: string;
    };
    expect(parsedJson.event).toBe("test.ping");
    expect(parsedJson.timestamp).toBe(fixedIso);
    expect(parsedJson.subject).toBe("[Rin] 测试通知");
    expect(parsedJson.text).toBe("Ping!\n\n发送时间：2026-12-18 15:28:04 (UTC+8)");
  });

  test("linkifies http/https URLs in HTML email body while keeping plain text and preventing XSS", () => {
    const rendered = renderNotificationTemplate({
      event: "unknown.event",
      payload: {
        title: "New Comment",
        content:
          "Check (https://blog.example/posts/hello?a=1&b=2). Also see https://en.wikipedia.org/wiki/Foo_(bar)，and ignore javascript:alert(1) or data:text/html,<script>x</script>",
        url: "/posts/hello#comment-9",
      },
      siteName: "Rin",
      siteOrigin: "https://blog.example/",
      locale: "en",
      timestamp: fixedIso,
    });

    // Plain text stays plain (no HTML anchor tags)
    expect(rendered.text).not.toContain("<a ");
    expect(rendered.text).toContain("Link: https://blog.example/posts/hello#comment-9");

    // HTML converts https URLs to clickable anchors with escaped query params and trimmed trailing punctuation
    expect(rendered.html).toContain(
      '(<a href="https://blog.example/posts/hello?a=1&amp;b=2" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;word-break:break-all;">https://blog.example/posts/hello?a=1&amp;b=2</a>).',
    );
    expect(rendered.html).toContain(
      '<a href="https://en.wikipedia.org/wiki/Foo_(bar)" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;word-break:break-all;">https://en.wikipedia.org/wiki/Foo_(bar)</a>，',
    );
    expect(rendered.html).toContain(
      'Link: <a href="https://blog.example/posts/hello#comment-9" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;word-break:break-all;">https://blog.example/posts/hello#comment-9</a>',
    );
    // Untrusted schemes and raw HTML stay escaped, never linkified
    expect(rendered.html).not.toContain('href="javascript:');
    expect(rendered.html).not.toContain('href="data:');
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain("&lt;script&gt;x&lt;/script&gt;");

    expect(linkifyPlainTextToHtml('Visit "https://a.test/x", please.')).toBe(
      'Visit &quot;<a href="https://a.test/x" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;word-break:break-all;">https://a.test/x</a>&quot;, please.',
    );
  });

  test("falls back to siteOrigin when payload.url contains backslash, protocol-relative prefix, or control chars", () => {
    for (const badUrl of [
      "/\\evil.com/phish",
      "//evil.com/phish",
      "/posts/a\\b",
      "/posts/a\x00b",
      "/posts/a\r\nHeader: x",
      "/posts/a\x1fb",
      "/posts/a\x7fb",
    ]) {
      const rendered = renderNotificationTemplate({
        event: "unknown.event",
        payload: { title: "Alert", content: "Body", url: badUrl },
        siteName: "Rin",
        siteOrigin: "https://blog.example/",
        locale: "en",
        timestamp: fixedIso,
      });
      expect(rendered.text).toContain("Link: https://blog.example\n");
      expect(rendered.text).not.toContain("evil.com");
      expect(rendered.text).not.toContain("\\");
      expect(rendered.html).not.toContain("evil.com");
    }
  });
});
