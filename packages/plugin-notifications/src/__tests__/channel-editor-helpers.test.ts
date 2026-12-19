import { describe, expect, test } from "bun:test";
import type { PluginConfigField } from "@openrin/plugin-kernel/server";
import type { NotificationEventDTO } from "../admin/api.ts";
import {
  buildSubmittedChannelEvents,
  filterOptInEvents,
  filterSubscribableEvents,
  filterTemplateEvents,
  localizeNotificationField,
  localizeNotificationOptionLabel,
} from "../admin/channel-editor-helpers.ts";
import { isValidDeliveryScope, resolveDeliveryScope } from "../delivery-scope.ts";
import {
  normalizeChannelDeliveryConfig,
  resolvePersistedChannelEvents,
} from "../server/routes-helpers.ts";

describe("channel-editor-helpers localization", () => {
  test("localizes field label, description, and placeholder with locale fallback", () => {
    const field: PluginConfigField = {
      key: "mode",
      label: "Delivery Mode",
      description: "Choose how messages are formatted",
      placeholder: "Optional format",
      type: "string",
      i18n: {
        "zh-CN": {
          label: "投递模式",
          description: "选择消息的发送格式",
          placeholder: "可选格式",
        },
        "zh-TW": {
          label: "投遞模式",
          description: "選擇訊息的傳送格式",
          placeholder: "選用格式",
        },
        ja: {
          label: "配信モード",
          description: "メッセージの送信形式を選択",
          placeholder: "任意の形式",
        },
      },
    };

    expect(localizeNotificationField("en", field)).toEqual({
      label: "Delivery Mode",
      description: "Choose how messages are formatted",
      placeholder: "Optional format",
    });
    expect(localizeNotificationField("zh-CN", field)).toEqual({
      label: "投递模式",
      description: "选择消息的发送格式",
      placeholder: "可选格式",
    });
    expect(localizeNotificationField("ja", field)).toEqual({
      label: "配信モード",
      description: "メッセージの送信形式を選択",
      placeholder: "任意の形式",
    });
  });

  test("localizes select option labels via option.i18n and falls back to base label", () => {
    const option = {
      value: "compact",
      label: "Compact",
      i18n: {
        "zh-CN": "紧凑",
        "zh-TW": "緊湊",
        ja: "コンパクト",
      },
    };

    expect(localizeNotificationOptionLabel("zh-CN", option)).toBe("紧凑");
    expect(localizeNotificationOptionLabel("zh-TW", option)).toBe("緊湊");
    expect(localizeNotificationOptionLabel("ja", option)).toBe("コンパクト");
    expect(localizeNotificationOptionLabel("en", option)).toBe("Compact");
  });
});

describe("channel-editor-helpers event filtering", () => {
  const sampleEvents: NotificationEventDTO[] = [
    {
      id: "comment.created",
      name: "New Comment",
      description: "",
      variables: [],
      optInOnly: false,
      audience: "admin",
    },
    {
      id: "entry.published",
      name: "Entry Published",
      description: "",
      variables: [],
      optInOnly: true,
      audience: "admin",
    },
    {
      id: "comment.replyNotice",
      name: "Comment Reply Notice",
      description: "",
      variables: [],
      optInOnly: false,
      audience: "recipient",
    },
  ];

  test("excludes recipient events from subscription checklist and isolates optInOnly events", () => {
    expect(filterSubscribableEvents(sampleEvents).map((e) => e.id)).toEqual([
      "comment.created",
      "entry.published",
    ]);
    expect(filterOptInEvents(sampleEvents).map((e) => e.id)).toEqual(["entry.published"]);
  });

  test("allows recipient events in template selector only for email providers", () => {
    expect(filterTemplateEvents(sampleEvents, "email").map((e) => e.id)).toEqual([
      "comment.created",
      "entry.published",
      "comment.replyNotice",
    ]);
    expect(filterTemplateEvents(sampleEvents, "webhook").map((e) => e.id)).toEqual([
      "comment.created",
      "entry.published",
    ]);
  });

  test("builds submitted events preserving explicit opt-in selections alongside wildcard *", () => {
    expect(buildSubmittedChannelEvents(true, [], sampleEvents)).toEqual(["*"]);
    expect(
      buildSubmittedChannelEvents(true, ["entry.published", "comment.created"], sampleEvents),
    ).toEqual(["*", "entry.published"]);
    expect(
      buildSubmittedChannelEvents(false, ["comment.created", "comment.replyNotice"], sampleEvents),
    ).toEqual(["comment.created"]);
    expect(
      buildSubmittedChannelEvents(true, ["entry.published"], sampleEvents, "recipient_only"),
    ).toEqual([]);
    expect(
      buildSubmittedChannelEvents(false, ["comment.created"], sampleEvents, "admin_only"),
    ).toEqual(["comment.created"]);
  });
});

describe("deliveryScope validation and event persistence helpers", () => {
  test("validates and resolves deliveryScope with backward-compatible default 'both'", () => {
    expect(isValidDeliveryScope("both")).toBe(true);
    expect(isValidDeliveryScope("admin_only")).toBe(true);
    expect(isValidDeliveryScope("recipient_only")).toBe(true);
    expect(isValidDeliveryScope("invalid")).toBe(false);
    expect(isValidDeliveryScope(undefined)).toBe(false);

    expect(resolveDeliveryScope(undefined)).toBe("both");
    expect(resolveDeliveryScope({})).toBe("both");
    expect(resolveDeliveryScope({ deliveryScope: "invalid" })).toBe("both");
    expect(resolveDeliveryScope({ deliveryScope: "admin_only" })).toBe("admin_only");
    expect(resolveDeliveryScope({ deliveryScope: "recipient_only" })).toBe("recipient_only");
  });

  test("normalizes deliveryScope per provider category and rejects invalid values on email", () => {
    expect(normalizeChannelDeliveryConfig("email", { from: "a@b.com" })).toEqual({
      ok: true,
      config: { from: "a@b.com" },
    });
    expect(normalizeChannelDeliveryConfig("email", { from: "a@b.com", deliveryScope: "" })).toEqual(
      {
        ok: true,
        config: { from: "a@b.com" },
      },
    );
    expect(
      normalizeChannelDeliveryConfig("email", { from: "a@b.com", deliveryScope: "recipient_only" }),
    ).toEqual({
      ok: true,
      config: { from: "a@b.com", deliveryScope: "recipient_only" },
    });
    expect(
      normalizeChannelDeliveryConfig("email", { from: "a@b.com", deliveryScope: "bogus" }),
    ).toEqual({ ok: false });
    expect(
      normalizeChannelDeliveryConfig("webhook", {
        url: "https://hooks.example",
        deliveryScope: "recipient_only",
      }),
    ).toEqual({
      ok: true,
      config: { url: "https://hooks.example" },
    });
  });

  test("allows empty events array only for recipient_only email channels", () => {
    expect(resolvePersistedChannelEvents("email", [], { deliveryScope: "recipient_only" })).toEqual(
      [],
    );
    expect(
      resolvePersistedChannelEvents("email", undefined, { deliveryScope: "recipient_only" }),
    ).toEqual([]);
    expect(resolvePersistedChannelEvents("email", [], { deliveryScope: "admin_only" })).toEqual([
      "*",
    ]);
    expect(resolvePersistedChannelEvents("email", [], { deliveryScope: "both" })).toEqual(["*"]);
    expect(resolvePersistedChannelEvents("email", [], {})).toEqual(["*"]);
    expect(
      resolvePersistedChannelEvents("webhook", [], { deliveryScope: "recipient_only" }),
    ).toEqual(["*"]);
  });
});
