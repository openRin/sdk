import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runI18nCheck } from "../lib/i18n-check.ts";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "openrin-i18n-schemas-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf-8");
  }
  return dir;
}

function minimalDicts(
  extra?: Record<string, Record<string, Record<string, string>>>,
): Record<string, string> {
  const files: Record<string, string> = {};
  for (const loc of ["en", "zh-CN", "zh-TW", "ja"] as const) {
    const data = { common: { ok: loc === "en" ? "OK" : "好" }, ...(extra?.[loc] ?? {}) };
    files[`packages/blog-core/src/i18n/dictionaries/${loc}/ui.ts`] =
      `export const ui = ${JSON.stringify(data, null, 2)} as const;\n`;
  }
  files["plugins/app/src/use.ts"] =
    `export const x = (t: (k: string) => string) => t("common.ok");\n`;
  return files;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("openrin check-i18n manifest & declarative schema guard", () => {
  test("1. fails on missing rin.plugin.json i18n or incomplete locale name/description", async () => {
    const root = createFixture({
      ...minimalDicts(),
      "plugins/no-i18n/rin.plugin.json": JSON.stringify({
        manifestVersion: 2,
        id: "no-i18n",
        name: "No I18n",
        description: "Missing i18n block",
      }),
      "plugins/partial/rin.plugin.json": JSON.stringify({
        manifestVersion: 2,
        id: "partial",
        name: "Partial",
        description: "Has description",
        i18n: {
          "zh-CN": { name: "部分", description: "有描述" },
          "zh-TW": { name: "部分" },
          ja: { description: "説明あり" },
        },
      }),
    });

    const res = await runI18nCheck(root);
    expect(res.ok).toBe(false);
    const manifestIssues = res.issues.filter((i) => i.category === "manifest-i18n");
    expect(manifestIssues.some((i) => i.key === "no-i18n.i18n")).toBe(true);
    expect(
      manifestIssues.some((i) => i.key === "partial.description" && i.locale === "zh-TW"),
    ).toBe(true);
    expect(manifestIssues.some((i) => i.key === "partial.name" && i.locale === "ja")).toBe(true);
  });

  test("2. fails on missing ThemeSettingsSchema field i18n while accepting complete adminThemes dictionary fallback", async () => {
    const root = createFixture({
      ...minimalDicts({
        en: {
          adminThemes: {
            field_accentColor: "Accent Color",
            opt_classic: "Classic",
          },
        },
        "zh-CN": {
          adminThemes: {
            field_accentColor: "主题色",
            opt_classic: "经典",
          },
        },
        "zh-TW": {
          adminThemes: {
            field_accentColor: "主題色",
            opt_classic: "經典",
          },
        },
        ja: {
          adminThemes: {
            field_accentColor: "アクセントカラー",
            opt_classic: "クラシック",
          },
        },
      }),
      "i18n-check.config.json": JSON.stringify({
        dynamicPatterns: ["^adminThemes\\."],
      }),
      "packages/theme-demo/src/settings.ts": `
        import type { ThemeSettingsSchema } from "@openrin/contracts/lite";
        export const themeSettings = [
          {
            key: "accentColor",
            label: "Accent Color",
            description: "Primary brand color",
            type: "color",
            defaultValue: "#fc466b",
          },
          {
            key: "layout",
            label: "Layout",
            type: "select",
            defaultValue: "classic",
            i18n: {
              "zh-CN": { label: "布局" },
              "zh-TW": { label: "版面" },
              ja: { label: "レイアウト" },
            },
            options: [
              { label: "Classic", value: "classic" },
              { label: "Compact", value: "compact" },
              { label: "2", value: "2" },
              { label: "Custom", value: "custom", unlocalized: true },
            ],
          },
          {
            key: "invertSvgLogoInDark",
            label: "Invert SVG Logo in Dark Mode",
            type: "boolean",
            defaultValue: true,
          },
          {
            key: "showAdminEntry",
            label: "Show Admin Entry",
            type: "boolean",
            defaultValue: true,
          },
        ] as const satisfies ThemeSettingsSchema;
      `,
    });

    const res = await runI18nCheck(root);
    expect(res.ok).toBe(false);
    const schemaIssues = res.issues.filter((i) => i.category === "schema-i18n");
    // accentColor.label covered by adminThemes.field_accentColor, so NOT flagged:
    expect(schemaIssues.some((i) => i.key === "accentColor.label")).toBe(false);
    // accentColor.description NOT in adminThemes or inline i18n -> flagged:
    expect(schemaIssues.filter((i) => i.key === "accentColor.description")).toHaveLength(3);
    // classic covered by adminThemes.opt_classic, "2" is numeric, custom has unlocalized: true:
    expect(schemaIssues.some((i) => i.key === "layout.options.classic")).toBe(false);
    expect(schemaIssues.some((i) => i.key === "layout.options.2")).toBe(false);
    expect(schemaIssues.some((i) => i.key === "layout.options.custom")).toBe(false);
    // compact missing -> flagged:
    expect(schemaIssues.filter((i) => i.key === "layout.options.compact")).toHaveLength(3);
    // invertSvgLogoInDark & showAdminEntry missing -> flagged:
    expect(schemaIssues.filter((i) => i.key === "invertSvgLogoInDark.label")).toHaveLength(3);
    expect(schemaIssues.filter((i) => i.key === "showAdminEntry.label")).toHaveLength(3);
  });

  test("3. fails on missing PluginConfigSchema i18n (label, description, group, prose placeholder)", async () => {
    const root = createFixture({
      ...minimalDicts(),
      "plugins/demo/rin.plugin.json": JSON.stringify({
        manifestVersion: 2,
        id: "demo",
        name: "Demo",
        description: "Demo plugin",
        configSchema: "./src/config.ts",
        i18n: {
          "zh-CN": { name: "演示", description: "演示插件" },
          "zh-TW": { name: "示範", description: "示範外掛" },
          ja: { name: "デモ", description: "デモプラグイン" },
        },
      }),
      "plugins/demo/src/config.ts": `
        export default [
          {
            key: "autoRun",
            label: "Auto Run",
            description: "Run automatically on publish",
            type: "boolean",
          },
          {
            key: "apiUrl",
            label: "API URL",
            type: "url",
            placeholder: "https://api.example.com/v1",
            i18n: {
              "zh-CN": { label: "API 地址" },
              "zh-TW": { label: "API 位址" },
              ja: { label: "API URL" },
            },
          },
          {
            key: "note",
            label: "Note",
            type: "string",
            placeholder: "Enter optional note here",
            i18n: {
              "zh-CN": { label: "备注" },
              "zh-TW": { label: "備註" },
              ja: { label: "メモ" },
            },
          },
        ];
      `,
    });

    const res = await runI18nCheck(root);
    expect(res.ok).toBe(false);
    const schemaIssues = res.issues.filter((i) => i.category === "schema-i18n");
    expect(schemaIssues.filter((i) => i.key === "autoRun.label")).toHaveLength(3);
    expect(schemaIssues.filter((i) => i.key === "autoRun.description")).toHaveLength(3);
    // URL literal placeholder does not need translation:
    expect(schemaIssues.some((i) => i.key === "apiUrl.placeholder")).toBe(false);
    // English prose placeholder requires translation in all 3 non-base locales:
    expect(schemaIssues.filter((i) => i.key === "note.placeholder")).toHaveLength(3);
  });

  test("4. fails on missing NotificationProvider ja.placeholder and NotificationEvent defaultTemplates locale", async () => {
    const root = createFixture({
      ...minimalDicts(),
      "plugins/notify-ext/src/server.ts": `
        import type { NotificationProviderDefinition, NotificationEventDefinition } from "@openrin/plugin-kernel/server";

        export const provider: NotificationProviderDefinition = {
          id: "custom-hook",
          name: "Custom Hook",
          description: "Send custom hook",
          category: "webhook",
          i18n: {
            "zh-CN": { name: "自定义 Hook", description: "发送自定义回调" },
            "zh-TW": { name: "自訂 Hook", description: "發送自訂回呼" },
            ja: { name: "カスタム Hook", description: "カスタムフックを送信" },
          },
          configSchema: [
            {
              key: "secret",
              label: "Signing Secret",
              type: "secret",
              placeholder: "Optional HMAC secret",
              i18n: {
                "zh-CN": { label: "签名密钥", placeholder: "可选 HMAC 密钥" },
                "zh-TW": { label: "簽章金鑰", placeholder: "選用 HMAC 金鑰" },
                ja: { label: "署名シークレット" },
              },
            },
          ],
          async send() {
            return { ok: true };
          },
        };

        export const eventDef: NotificationEventDefinition = {
          id: "order.created",
          name: "Order Created",
          i18n: {
            "zh-CN": { name: "新订单" },
            "zh-TW": { name: "新訂單" },
            ja: { name: "新規注文" },
          },
          defaultTemplates: {
            en: { subject: "New order", body: "Order placed" },
            "zh-CN": { subject: "新订单", body: "收到新订单" },
            "zh-TW": { subject: "新訂單", body: "收到新訂單" },
          },
        };
      `,
    });

    const res = await runI18nCheck(root);
    expect(res.ok).toBe(false);
    const schemaIssues = res.issues.filter((i) => i.category === "schema-i18n");
    expect(schemaIssues.some((i) => i.key === "secret.placeholder" && i.locale === "ja")).toBe(
      true,
    );
    expect(
      schemaIssues.some((i) => i.key === "order.created.defaultTemplates.ja" && i.locale === "ja"),
    ).toBe(true);
  });

  test("5. fails on missing AdminResourceSpec i18n (label, columns, filters, actions, confirmI18n)", async () => {
    const root = createFixture({
      ...minimalDicts(),
      "plugins/links/src/server.ts": `
        export function register(resources: { register: (id: string, spec: unknown) => void }) {
          resources.register("links", {
            id: "links",
            label: "Links",
            permission: "site:manage",
            source: { kind: "d1-table", table: "links" },
            columns: [{ key: "name", label: "Name" }],
            filters: [
              {
                key: "method",
                label: "Method",
                options: [
                  { label: "GET", value: "GET" },
                  { label: "Approved", value: "approved" },
                ],
              },
            ],
            actions: [
              {
                id: "remove",
                label: "Remove",
                scope: "row",
                confirm: "Delete selected links?",
                async handler() {
                  return { updated: 0 };
                },
              },
            ],
          });
        }
      `,
    });

    const res = await runI18nCheck(root);
    expect(res.ok).toBe(false);
    const schemaIssues = res.issues.filter((i) => i.category === "schema-i18n");
    expect(schemaIssues.filter((i) => i.key === "links.label")).toHaveLength(3);
    expect(schemaIssues.filter((i) => i.key === "links.columns.name")).toHaveLength(3);
    expect(schemaIssues.filter((i) => i.key === "links.filters.method")).toHaveLength(3);
    // HTTP method literal "GET" is allowed unlocalized:
    expect(schemaIssues.some((i) => i.key === "links.filters.method.options.GET")).toBe(false);
    // "Approved" requires i18n:
    expect(
      schemaIssues.filter((i) => i.key === "links.filters.method.options.approved"),
    ).toHaveLength(3);
    expect(schemaIssues.filter((i) => i.key === "links.actions.remove")).toHaveLength(3);
    expect(schemaIssues.filter((i) => i.key === "links.actions.remove.confirm")).toHaveLength(3);
  });

  test("6. passes clean fixture with complete 4-locale manifest, theme, plugin config, notification, and resource", async () => {
    const root = createFixture({
      ...minimalDicts(),
      "plugins/clean/rin.plugin.json": JSON.stringify({
        manifestVersion: 2,
        id: "clean",
        name: "Clean Plugin",
        description: "Fully localized plugin",
        i18n: {
          "zh-CN": { name: "完整插件", description: "完整多语言插件" },
          "zh-TW": { name: "完整外掛", description: "完整多語系外掛" },
          ja: { name: "クリーンプラグイン", description: "完全多言語プラグイン" },
        },
      }),
      "plugins/clean/src/schemas.ts": `
        import { defineThemeSettingsSchema } from "@openrin/contracts";
        import { definePluginConfigSchema } from "@openrin/plugin-kernel/schema";
        import { defineAdminResource } from "@openrin/edge-core/resources";

        export const themeSchema = defineThemeSettingsSchema([
          {
            key: "mode",
            label: "Mode",
            type: "select",
            defaultValue: "auto",
            i18n: {
              "zh-CN": { label: "模式" },
              "zh-TW": { label: "模式" },
              ja: { label: "モード" },
            },
            options: [
              {
                label: "Auto",
                value: "auto",
                i18n: { "zh-CN": "自动", "zh-TW": "自動", ja: "自動" },
              },
            ],
          },
        ]);

        export const pluginSchema = definePluginConfigSchema([
          {
            key: "endpoint",
            label: "Endpoint",
            type: "url",
            placeholder: "https://blog.example.com/hook",
            i18n: {
              "zh-CN": { label: "端点地址" },
              "zh-TW": { label: "端點位址" },
              ja: { label: "エンドポイント" },
            },
          },
        ]);

        export const resourceSpec = defineAdminResource({
          id: "items",
          label: "Items",
          i18n: { "zh-CN": "条目", "zh-TW": "項目", ja: "アイテム" },
          permission: "site:manage",
          source: { kind: "d1-table", table: "items" },
          columns: [
            {
              key: "title",
              label: "Title",
              i18n: { "zh-CN": "标题", "zh-TW": "標題", ja: "タイトル" },
            },
          ],
          actions: [
            {
              id: "approve",
              label: "Approve",
              i18n: { "zh-CN": "通过", "zh-TW": "通過", ja: "承認" },
              scope: "row",
              confirm: "Approve item?",
              confirmI18n: { "zh-CN": "确认通过？", "zh-TW": "確認通過？", ja: "承認しますか？" },
              async handler() {
                return { updated: 1 };
              },
            },
          ],
        });
      `,
    });

    const res = await runI18nCheck(root);
    expect(res.issues).toEqual([]);
    expect(res.ok).toBe(true);
  });
});
