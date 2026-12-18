import { describe, expect, test } from "bun:test";
import {
  type ExtendedColumnSpec,
  formatResourceBadgeValue,
  formatResourceMetaValue,
  pickLocalizedText,
} from "../pages/resource-helpers.ts";

describe("pickLocalizedText", () => {
  test("follows exact -> case-insensitive -> base lang -> en -> fallback order", () => {
    const i18n = {
      "zh-CN": "简体中文",
      zh: "通用中文",
      en: "English",
    };

    expect(pickLocalizedText("Fallback", i18n, "zh-CN")).toBe("简体中文");
    expect(pickLocalizedText("Fallback", i18n, "zh-cn")).toBe("简体中文");
    expect(pickLocalizedText("Fallback", i18n, "zh-TW")).toBe("通用中文");
    expect(pickLocalizedText("Fallback", { "zh-CN": "简体中文", en: "English" }, "zh-TW")).toBe(
      "简体中文",
    );
    expect(pickLocalizedText("Fallback", i18n, "ja")).toBe("English");
    expect(pickLocalizedText("Fallback", { "zh-CN": "简体中文" }, "ja")).toBe("Fallback");
    expect(pickLocalizedText("Fallback", undefined, "zh-CN")).toBe("Fallback");
  });
});

describe("formatResourceMetaValue and formatResourceBadgeValue", () => {
  const sourceCol: ExtendedColumnSpec = {
    key: "source",
    label: "Source",
    type: "text",
    valueLabels: {
      manual: { "zh-CN": "手动", en: "Manual" },
      monitor: { "zh-CN": "监控", en: "Monitor" },
      email: "Email",
    },
  };

  test("resolves localized valueLabels with locale fallback in formatResourceMetaValue", () => {
    expect(formatResourceMetaValue(sourceCol, "manual", "zh-CN")).toBe("手动");
    expect(formatResourceMetaValue(sourceCol, "manual", "zh-cn")).toBe("手动");
    expect(formatResourceMetaValue(sourceCol, "monitor", "ja")).toBe("Monitor");
    expect(formatResourceMetaValue(sourceCol, "email", "zh-CN")).toBe("Email");
    expect(formatResourceMetaValue(sourceCol, "mcp", "zh-CN")).toBe("mcp");
    expect(formatResourceMetaValue(sourceCol, "", "zh-CN")).toBe("—");
    expect(formatResourceMetaValue(sourceCol, null, "zh-CN")).toBe("—");
  });

  test("falls back to badgeLabels in formatResourceMetaValue and applies suffix", () => {
    const col: ExtendedColumnSpec = {
      key: "severity",
      label: "Severity",
      type: "text",
      suffix: "!",
      badgeLabels: {
        high: { "zh-CN": "高", en: "High" },
      },
    };
    expect(formatResourceMetaValue(col, "high", "zh-CN")).toBe("高!");
    expect(formatResourceMetaValue(col, "high", "ja")).toBe("High!");
  });

  test("formatResourceBadgeValue uses locale fallback for badgeLabels", () => {
    const col: ExtendedColumnSpec = {
      key: "status",
      label: "Status",
      type: "badge",
      badgeLabels: {
        open: { "zh-CN": "进行中", en: "Open" },
      },
    };
    const t = (k: string) => k;
    expect(formatResourceBadgeValue(col, "open", "zh-CN", t)).toBe("进行中");
    expect(formatResourceBadgeValue(col, "open", "ja", t)).toBe("Open");
  });
});
