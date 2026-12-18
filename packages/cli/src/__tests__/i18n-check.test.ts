import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseCheckI18nArgs } from "../commands/check-i18n.ts";
import { extractPlaceholders, formatI18nCheckReport, runI18nCheck } from "../lib/i18n-check.ts";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "openrin-i18n-check-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf-8");
  }
  return dir;
}

function baseLocales(
  entries: Record<string, Record<string, Record<string, string>>>,
): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [locale, sections] of Object.entries(entries)) {
    files[`packages/blog-core/src/i18n/dictionaries/${locale}/ui.ts`] =
      `export const ui = ${JSON.stringify(sections, null, 2)} as const;\n`;
  }
  return files;
}

function baseErrors(entries: Record<string, Record<string, string>>): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [locale, map] of Object.entries(entries)) {
    files[`packages/blog-core/src/i18n/errors/${locale}.ts`] =
      `export const errors = ${JSON.stringify(map, null, 2)} as const;\n`;
  }
  return files;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("openrin check-i18n", () => {
  test("1. catches missing UI key at t() call site and missing server error key (ignoring AppError.raw)", async () => {
    const root = createFixture({
      ...baseLocales({
        en: { common: { save: "Save" } },
        "zh-CN": { common: { save: "保存" } },
        "zh-TW": { common: { save: "儲存" } },
        ja: { common: { save: "保存" } },
      }),
      ...baseErrors({
        en: { "entries.notFound": "Entry not found" },
        "zh-CN": { "entries.notFound": "文章不存在" },
        "zh-TW": { "entries.notFound": "文章不存在" },
        ja: { "entries.notFound": "記事が見つかりません" },
      }),
      "plugins/demo/src/app.ts": `
        export function run(t: (k: string) => string) {
          const msg = \`prefix: \${t("common.save")} / \${t("missing.inTemplate")}\`;
          t("missing.key");
          if (Math.random() > 0.5) throw new AppError("NOT_FOUND", 404, "entries.notFound");
          if (Math.random() > 0.5) throw new AppError("BAD_REQUEST", 400, "missing.serverErr");
          throw AppError.raw("BAD_REQUEST", 400, msg);
        }
      `,
    });

    const result = await runI18nCheck(root);
    expect(result.ok).toBe(false);
    const missing = result.issues.filter((i) => i.category === "missing-key");
    expect(missing.map((i) => i.key).sort()).toEqual([
      "missing.inTemplate",
      "missing.key",
      "missing.serverErr",
    ]);
  });

  test("2. catches missing key in ja locale vs en (locale parity)", async () => {
    const root = createFixture({
      ...baseLocales({
        en: { common: { save: "Save", cancel: "Cancel" } },
        "zh-CN": { common: { save: "保存", cancel: "取消" } },
        "zh-TW": { common: { save: "儲存", cancel: "取消" } },
        ja: { common: { save: "保存" } },
      }),
      "plugins/demo/src/view.vue": `
        <template>
          <button>{{ t("common.save") }}</button>
          <button>{{ t("common.cancel") }}</button>
        </template>
      `,
    });

    const result = await runI18nCheck(root);
    expect(result.ok).toBe(false);
    const parity = result.issues.filter((i) => i.category === "locale-parity");
    expect(parity).toHaveLength(1);
    expect(parity[0]?.locale).toBe("ja");
    expect(parity[0]?.key).toBe("common.cancel");
  });

  test("3. catches unused key defined in dictionaries but never referenced", async () => {
    const root = createFixture({
      ...baseLocales({
        en: { common: { save: "Save", orphan: "Never used" } },
        "zh-CN": { common: { save: "保存", orphan: "从未使用" } },
        "zh-TW": { common: { save: "儲存", orphan: "從未使用" } },
        ja: { common: { save: "保存", orphan: "未使用" } },
      }),
      "plugins/demo/src/app.ts": `export const label = (t: (k: string) => string) => t("common.save");\n`,
    });

    const result = await runI18nCheck(root);
    expect(result.ok).toBe(false);
    const unused = result.issues.filter((i) => i.category === "unused-key");
    expect(unused).toHaveLength(1);
    expect(unused[0]?.key).toBe("common.orphan");
    expect(unused[0]?.file).toContain("en/ui.ts");
  });

  test("4. catches in-file duplicate object key and cross-file collision within same locale", async () => {
    const root = createFixture({
      "packages/blog-core/src/i18n/dictionaries/en/a.ts": `
        export const a = {
          adminSettings: {
            title: "Settings",
            title: "Settings Duplicate",
            shared: "From A",
          },
        } as const;
      `,
      "packages/blog-core/src/i18n/dictionaries/en/b.ts": `
        export const b = {
          adminSettings: {
            shared: "From B",
          },
        } as const;
      `,
      ...baseLocales({
        "zh-CN": { adminSettings: { title: "设置", shared: "共享" } },
        "zh-TW": { adminSettings: { title: "設定", shared: "共享" } },
        ja: { adminSettings: { title: "設定", shared: "共有" } },
      }),
      "plugins/demo/src/app.ts": `
        export const meta = { titleKey: "adminSettings.title", descKey: "adminSettings.shared" };
      `,
    });

    const result = await runI18nCheck(root);
    expect(result.ok).toBe(false);

    const inFile = result.issues.filter((i) => i.category === "duplicate-in-file");
    expect(inFile).toHaveLength(1);
    expect(inFile[0]?.key).toBe("adminSettings.title");
    expect(inFile[0]?.line).toBe(5);

    const crossFile = result.issues.filter((i) => i.category === "duplicate-cross-file");
    expect(crossFile).toHaveLength(1);
    expect(crossFile[0]?.key).toBe("adminSettings.shared");
    expect(crossFile[0]?.locale).toBe("en");
  });

  test("5. catches cross-layer duplicated/shadowed key between blog-core and plugin admin.addMessages", async () => {
    const root = createFixture({
      ...baseLocales({
        en: { adminSettings: { entriesReadingSection: "Reading & Display" } },
        "zh-CN": { adminSettings: { entriesReadingSection: "阅读与展示" } },
        "zh-TW": { adminSettings: { entriesReadingSection: "閱讀與顯示" } },
        ja: { adminSettings: { entriesReadingSection: "閲覧と表示" } },
      }),
      "plugins/entries/src/admin.ts": `
        export function register(admin: { addMessages: (l: string, m: object) => void }) {
          admin.addMessages("en", { adminSettings: { entriesReadingSection: "Reading & Display" } });
          admin.addMessages("zh-CN", { adminSettings: { entriesReadingSection: "阅读与展示" } });
          admin.addMessages("zh-TW", { adminSettings: { entriesReadingSection: "閱讀與顯示" } });
          admin.addMessages("ja", { adminSettings: { entriesReadingSection: "閲覧と表示" } });
          return { titleKey: "adminSettings.entriesReadingSection" };
        }
      `,
    });

    const result = await runI18nCheck(root);
    expect(result.ok).toBe(false);
    const crossLayer = result.issues.filter((i) => i.category === "duplicate-cross-layer");
    expect(crossLayer).toHaveLength(1);
    expect(crossLayer[0]?.key).toBe("adminSettings.entriesReadingSection");
    expect(crossLayer[0]?.file).toBe("plugins/entries/src/admin.ts");
  });

  test("6. catches placeholder mismatch across locales ({{count}} vs {{n}})", async () => {
    const root = createFixture({
      ...baseLocales({
        en: { batch: { selected: "{{count}} selected", title: "Edit {label}" } },
        "zh-CN": { batch: { selected: "已选 {{n}} 项", title: "编辑 {{label}}" } },
        "zh-TW": { batch: { selected: "已選 {{count}} 項", title: "編輯 {label}" } },
        ja: { batch: { selected: "{{count}} 件選択", title: "{label}を編集" } },
      }),
      "plugins/demo/src/app.ts": `
        export const f = (t: (k: string) => string) => [t("batch.selected"), t("batch.title")];
      `,
    });

    const result = await runI18nCheck(root);
    expect(result.ok).toBe(false);
    const mismatch = result.issues.filter((i) => i.category === "placeholder-mismatch");
    expect(mismatch).toHaveLength(2);
    expect(mismatch.map((m) => m.key).sort()).toEqual(["batch.selected", "batch.title"]);
    expect(mismatch.every((m) => m.locale === "zh-CN")).toBe(true);
  });

  test("7. passes clean fixture with dynamicPatterns, exportedKeys, Vue SFC, and server error helpers", async () => {
    const root = createFixture({
      "i18n-check.config.json": JSON.stringify({
        dynamicPatterns: ["^adminModules\\.mod_"],
        exportedKeys: ["public.sharedBanner"],
      }),
      ...baseLocales({
        en: {
          common: { save: "Save ({{count}})" },
          adminModules: { mod_entries: "Entries" },
          public: { sharedBanner: "Welcome" },
        },
        "zh-CN": {
          common: { save: "保存 ({{count}})" },
          adminModules: { mod_entries: "文章" },
          public: { sharedBanner: "欢迎" },
        },
        "zh-TW": {
          common: { save: "儲存 ({{count}})" },
          adminModules: { mod_entries: "文章" },
          public: { sharedBanner: "歡迎" },
        },
        ja: {
          common: { save: "保存 ({{count}})" },
          adminModules: { mod_entries: "記事" },
          public: { sharedBanner: "ようこそ" },
        },
      }),
      ...baseErrors({
        en: { "entries.invalidPayload": "Invalid payload", "entries.notFound": "Not found" },
        "zh-CN": { "entries.invalidPayload": "参数无效", "entries.notFound": "未找到" },
        "zh-TW": { "entries.invalidPayload": "參數無效", "entries.notFound": "找不到" },
        ja: { "entries.invalidPayload": "無効な入力", "entries.notFound": "見つかりません" },
      }),
      "plugins/entries/src/Page.vue": `
        <script setup lang="ts">
        const title = { labelKey: "common.save" };
        </script>
        <template>
          <div>{{ t("common.save", { count: 3 }) }}</div>
        </template>
      `,
      "plugins/entries/src/server.ts": `
        export function handler(c: unknown, schema: unknown) {
          validateJson(schema, "entries.invalidPayload");
          return translateServerError("en", "entries.notFound");
        }
      `,
    });

    const result = await runI18nCheck(root);
    expect(result.ok).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(formatI18nCheckReport(result)).toContain("0 issues");
  });

  test("extractPlaceholders & parseCheckI18nArgs helpers", () => {
    expect(extractPlaceholders("Page {{page}} / {{total}} ({label})")).toEqual([
      "{label}",
      "{{page}}",
      "{{total}}",
    ]);
    expect(parseCheckI18nArgs("/tmp/base", ["--sdk", "--cwd", "sub"])).toEqual({
      cwd: "/tmp/base/sub",
      sdk: true,
      json: false,
    });
    expect(parseCheckI18nArgs("/tmp/base", ["--cwd=/abs/path", "--json"])).toEqual({
      cwd: "/abs/path",
      sdk: false,
      json: true,
    });
  });
});
