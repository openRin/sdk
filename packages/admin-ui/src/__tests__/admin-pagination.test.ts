/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { en_admin_core } from "../../../i18n/src/dictionaries/en/admin-core.ts";
import { ja_admin_core } from "../../../i18n/src/dictionaries/ja/admin-core.ts";
import { zh_CN_admin_core } from "../../../i18n/src/dictionaries/zh-CN/admin-core.ts";
import { zh_TW_admin_core } from "../../../i18n/src/dictionaries/zh-TW/admin-core.ts";
import * as paginationLib from "../lib/pagination.ts";

const componentPath = resolve(import.meta.dir, "../components/AdminPagination.vue");
const source = readFileSync(componentPath, "utf8");
const { descriptor } = parse(source, { filename: componentPath });
const templateContent = descriptor.template?.content ?? "";
const scriptContent = descriptor.scriptSetup?.content ?? "";
const styleContent = descriptor.styles.map((s) => s.content).join("\n");

type ExposedSetup = {
  isEditing: Vue.Ref<boolean>;
  jumpInput: Vue.Ref<string>;
  editInputRef: Vue.Ref<HTMLInputElement | HTMLInputElement[] | null>;
  currentPage: Vue.ComputedRef<number>;
  totalPages: Vue.ComputedRef<number>;
  showPagination: Vue.ComputedRef<boolean>;
  startEdit: () => Promise<void>;
  submitJump: () => void;
  cancelEdit: () => void;
  go: (next: number) => void;
};

function createTestInstance(initial: {
  page: number;
  pageSize: number;
  total: number;
  loading?: boolean;
  sticky?: boolean;
  scrollOnChange?: boolean;
}) {
  const emitted: number[] = [];
  const props = Vue.reactive({
    loading: false,
    sticky: true,
    scrollOnChange: false,
    ...initial,
  });
  const compiled = compileScript(descriptor, { id: "admin-pagination-test" });
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(compiled.content);
  const runtime: Record<string, unknown> = {
    useAdminI18n: () => ({ t: (key: string) => key }),
    ChevronLeft: {},
    ChevronRight: {},
    ...Vue,
    ...paginationLib,
  };
  // Map any aliased ESM imports (e.g. `defineComponent as _defineComponent`) into runtime scope.
  for (const match of js.matchAll(/^import\s*\{([^}]+)\}\s*from\s*["'][^"']+["'];?$/gm)) {
    for (const part of match[1]!.split(",")) {
      const [orig, alias] = part.trim().split(/\s+as\s+/);
      if (orig && alias && orig in runtime) runtime[alias] = runtime[orig];
    }
  }
  const body = js
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+default\s+/, "return ");
  const keys = Object.keys(runtime);
  const vals = Object.values(runtime);
  const factory = new Function(...keys, body) as (...args: unknown[]) => {
    setup: (
      p: typeof props,
      ctx: { emit: (e: string, v: number) => void; expose: () => void },
    ) => ExposedSetup;
  };
  const comp = factory(...vals);
  const scope = Vue.effectScope();
  const state = scope.run(() =>
    comp.setup(props, {
      emit: (event, val) => {
        if (event === "change") emitted.push(val);
      },
      expose: () => {},
    }),
  )!;
  return { props, emitted, state, stop: () => scope.stop() };
}

describe("AdminPagination glass pill redesign", () => {
  test("renders floating glassmorphic pill styles with zero left borders", () => {
    expect(source.split("\n").length).toBeLessThan(300);
    expect(styleContent).toContain("position: sticky;");
    expect(styleContent).toContain("bottom: 0.75rem;");
    expect(styleContent).toContain("pointer-events: none;");
    expect(styleContent).toContain("pointer-events: auto;");
    const webkitIdx = styleContent.indexOf("-webkit-backdrop-filter: blur(14px) saturate(160%);");
    const stdIdx = styleContent.indexOf("\n  backdrop-filter: blur(14px) saturate(160%);");
    expect(webkitIdx).toBeGreaterThan(-1);
    expect(stdIdx).toBeGreaterThan(webkitIdx);
    expect(styleContent).toContain("border-radius: 9999px;");
    expect(styleContent).toContain("background: transparent;");
    expect(styleContent).toContain("border: none;");
    expect(styleContent).toContain("cursor: text;");
    expect(styleContent).toContain("width: 2.75rem;");
    expect(styleContent).toContain("height: 2rem;");
    expect(styleContent).not.toContain("border-top:");
    expect(styleContent).not.toMatch(/border-left|border-inline-start/);
  });

  test("removes trailing jump form and RinButton in favor of inline active-page edit", () => {
    expect(source).not.toContain("RinButton");
    expect(source).not.toContain("admin-pagination-jump");
    expect(source).not.toContain("common.go");
    expect(scriptContent).not.toContain("> 7");
    expect(templateContent).toContain('class="admin-pagination-pill"');
    expect(templateContent).toContain('class="admin-pagination-edit-form"');
    expect(templateContent).toContain('type="text"');
    expect(templateContent).toContain('inputmode="numeric"');
    expect(templateContent).toContain('pattern="[0-9]*"');
    expect(templateContent).toContain("t('common.jumpToPage')");
    expect(templateContent).toContain("t('common.clickToJump')");
    expect(templateContent).toContain("t('common.pageInfo'");
    expect(templateContent).toContain('@keydown.esc.prevent.stop="cancelEdit"');
    expect(templateContent).toContain('@blur="cancelEdit"');
    expect(templateContent).toContain('@submit.prevent="submitJump"');
    expect(templateContent).toContain("novalidate");
  });

  test("supports mobile compact inline jump inside the same pill", () => {
    expect(templateContent).toContain('class="admin-pagination-total"');
    expect(templateContent).toContain("/ {{ totalPages }}");
    expect(styleContent).toMatch(/@media\s*\(max-width:\s*640px\)/);
    expect(styleContent).toContain(
      '.admin-pagination-list > .admin-pagination-btn:not([data-active="true"])',
    );
    expect(styleContent).toContain(".admin-pagination-ellipsis");
    expect(styleContent).toContain(".admin-pagination-total");
  });

  test("inline active-page edit prefills, focuses, selects, commits on Enter, and guards blur", async () => {
    const inst = createTestInstance({ page: 2, pageSize: 10, total: 30 });
    expect(inst.state.showPagination.value).toBe(true);
    expect(inst.state.totalPages.value).toBe(3);

    let focused = 0;
    let selected = 0;
    inst.state.editInputRef.value = {
      focus: () => {
        focused += 1;
      },
      select: () => {
        selected += 1;
      },
    } as unknown as HTMLInputElement;

    // Works even when totalPages <= 7
    await inst.state.startEdit();
    expect(inst.state.isEditing.value).toBe(true);
    expect(inst.state.jumpInput.value).toBe("2");
    expect(focused).toBe(1);
    expect(selected).toBe(1);

    // Enter commits target and trailing blur is ignored
    inst.state.jumpInput.value = "3";
    inst.state.submitJump();
    expect(inst.state.isEditing.value).toBe(false);
    expect(inst.state.jumpInput.value).toBe("");
    inst.state.cancelEdit();
    expect(inst.emitted).toEqual([3]);
    inst.stop();
  });

  test("inline edit clamps out-of-range values, skips invalid/no-op, cancels on Escape/blur/prop changes", async () => {
    const inst = createTestInstance({ page: 4, pageSize: 10, total: 200 });

    // Clamps > totalPages
    await inst.state.startEdit();
    inst.state.jumpInput.value = "999";
    inst.state.submitJump();
    expect(inst.emitted).toEqual([20]);

    // Empty / non-numeric closes without emitting
    await inst.state.startEdit();
    inst.state.jumpInput.value = "abc";
    inst.state.submitJump();
    expect(inst.state.isEditing.value).toBe(false);
    expect(inst.emitted).toEqual([20]);

    // Same page closes without redundant emit
    await inst.state.startEdit();
    inst.state.jumpInput.value = "4";
    inst.state.submitJump();
    expect(inst.emitted).toEqual([20]);

    // Cancel (Escape / blur) closes without emitting
    await inst.state.startEdit();
    inst.state.jumpInput.value = "12";
    inst.state.cancelEdit();
    expect(inst.state.isEditing.value).toBe(false);
    expect(inst.state.jumpInput.value).toBe("");
    expect(inst.emitted).toEqual([20]);

    // Auto-cancels when props.page changes or props.loading becomes true
    await inst.state.startEdit();
    inst.props.page = 5;
    await Vue.nextTick();
    expect(inst.state.isEditing.value).toBe(false);

    await inst.state.startEdit();
    inst.props.loading = true;
    await Vue.nextTick();
    expect(inst.state.isEditing.value).toBe(false);
    inst.stop();
  });

  test("defines clickToJump across all 4 admin-core locales", () => {
    expect(en_admin_core.common.clickToJump).toBe("Click to enter page, press Enter");
    expect(zh_CN_admin_core.common.clickToJump).toBe("点击输入页码，回车跳转");
    expect(zh_TW_admin_core.common.clickToJump).toBe("點擊輸入頁碼，按 Enter 跳轉");
    expect(ja_admin_core.common.clickToJump).toBe("クリックしてページを入力、Enterで移動");
  });
});
