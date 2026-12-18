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
  });
});
