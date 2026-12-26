import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { getFocusableElements, restoreFocus } from "../composables/useDialogFocus.ts";
import { useDismissableLayer } from "../composables/useDismissableLayer.ts";

class FakeDomElement {
  tagName: string;
  id: string;
  tabIndex = 0;
  disabled = false;
  type = "";
  isConnected = true;
  parentElement: FakeDomElement | null = null;
  children: FakeDomElement[] = [];
  attrs = new Map<string, string>();
  focusCalls: Array<FocusOptions | undefined> = [];

  constructor(tag: string, id: string, attrs: Record<string, string> = {}) {
    this.tagName = tag.toUpperCase();
    this.id = id;
    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }
    Vue.markRaw(this);
  }

  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === "tabindex") this.tabIndex = Number(v);
    if (k === "disabled") this.disabled = true;
    if (k === "type") this.type = v;
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }

  append(...nodes: FakeDomElement[]) {
    for (const n of nodes) {
      n.parentElement = this;
      this.children.push(n);
    }
  }

  contains(other: unknown): boolean {
    if (!(other instanceof FakeDomElement)) return false;
    let cur: FakeDomElement | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  focus(options?: FocusOptions) {
    this.focusCalls.push(options);
    (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement =
      this;
  }

  querySelectorAll(selector: string): FakeDomElement[] {
    const results: FakeDomElement[] = [];
    const match = (node: FakeDomElement): boolean => {
      if (selector.includes("a[href]") && node.tagName === "A" && node.hasAttribute("href")) {
        return true;
      }
      if (node.tagName === "BUTTON" && !node.hasAttribute("disabled") && !node.disabled) {
        return true;
      }
      if (
        node.tagName === "INPUT" &&
        !node.hasAttribute("disabled") &&
        !node.disabled &&
        node.getAttribute("type") !== "hidden"
      ) {
        return true;
      }
      const ti = node.getAttribute("tabindex");
      if (ti !== null && ti !== "-1") {
        return true;
      }
      return false;
    };
    const walk = (node: FakeDomElement) => {
      for (const child of node.children) {
        if (match(child)) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }
}

const origWindow = globalThis.window;
const origDocument = globalThis.document;

afterEach(() => {
  if (origWindow === undefined) {
    // @ts-expect-error test cleanup
    delete globalThis.window;
  } else {
    globalThis.window = origWindow;
  }
  if (origDocument === undefined) {
    // @ts-expect-error test cleanup
    delete globalThis.document;
  } else {
    globalThis.document = origDocument;
  }
});

function installFakeDom() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const fakeDoc = {
    activeElement: null as FakeDomElement | null,
  };
  const fakeWin = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, ev: Record<string, unknown>) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
  };
  // @ts-expect-error minimal test global
  globalThis.document = fakeDoc;
  // @ts-expect-error minimal test global
  globalThis.window = fakeWin;
  return { fakeDoc, fakeWin };
}

function compileRinPopoverFactory() {
  const componentPath = resolve(import.meta.dir, "../components/RinPopover.vue");
  const source = readFileSync(componentPath, "utf8");
  const { descriptor } = parse(source, { filename: componentPath });
  const compiled = compileScript(descriptor, { id: "rin-popover-a11y-test" });
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(compiled.content);

  const runtime: Record<string, unknown> = {
    ...Vue,
    getFocusableElements,
    restoreFocus,
    useDismissableLayer,
    useFloatingPosition: () => ({ coords: Vue.ref({ top: 0, left: 0 }) }),
  };
  for (const match of js.matchAll(/^import\s*\{([^}]+)\}\s*from\s*["'][^"']+["'];?$/gm)) {
    for (const part of match[1]!.split(",")) {
      const [orig, alias] = part.trim().split(/\s+as\s+/);
      if (orig && alias && orig in runtime) runtime[alias] = runtime[orig];
    }
  }
  const body = js
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+default\s+/, "return ");
  const factory = new Function(...Object.keys(runtime), body) as (...args: unknown[]) => {
    setup: (
      props: {
        open?: boolean;
        align?: "start" | "center" | "end";
        sideOffset?: number;
        contentClass?: string;
        backdrop?: boolean;
        dismissDisabled?: boolean;
        ariaLabel?: string;
        ariaLabelledby?: string;
      },
      ctx: { emit: (e: string, v: boolean) => void; expose: () => void },
    ) => {
      triggerRef: Vue.Ref<HTMLElement | null>;
      contentRef: Vue.Ref<HTMLElement | null>;
      isOpen: Vue.ComputedRef<boolean>;
      triggerAttrs: Vue.ComputedRef<{
        "aria-haspopup": "dialog";
        "aria-expanded": "true" | "false";
      }>;
      onBackdropClick: () => void;
    };
  };
  return { descriptor, comp: factory(...Object.values(runtime)) };
}

describe("RinPopover accessibility and focus management", () => {
  test("declares and binds optional ariaLabel and ariaLabelledby props on role=dialog", () => {
    const { descriptor } = compileRinPopoverFactory();
    const script = descriptor.scriptSetup?.content ?? "";
    const tpl = descriptor.template?.content ?? "";

    expect(script).toContain("ariaLabel?: string;");
    expect(script).toContain("ariaLabelledby?: string;");
    expect(script).toContain("triggerAttrs");
    expect(tpl).toContain('role="dialog"');
    expect(tpl).toContain(':aria-label="props.ariaLabel || undefined"');
    expect(tpl).toContain(':aria-labelledby="props.ariaLabelledby || undefined"');
    expect(tpl).not.toMatch(/<span[^>]*class="rin-popover-trigger"[^>]*aria-haspopup/);
    expect(tpl).not.toMatch(/<span[^>]*class="rin-popover-trigger"[^>]*aria-expanded/);
    expect(tpl).toContain(':trigger-attrs="triggerAttrs"');
    expect(tpl).toContain('@click="onBackdropClick"');
  });

  test("exposes reactive triggerAttrs and restores trigger focus on backdrop click", async () => {
    const { fakeDoc } = installFakeDom();
    const { comp } = compileRinPopoverFactory();

    const triggerWrap = new FakeDomElement("span", "trigger-wrap");
    const triggerBtn = new FakeDomElement("button", "trigger-btn");
    triggerWrap.append(triggerBtn);
    const contentEl = new FakeDomElement("div", "popover-content");
    const innerBtn = new FakeDomElement("button", "inner-btn");
    contentEl.append(innerBtn);
    fakeDoc.activeElement = innerBtn;

    const props = Vue.reactive({
      open: false,
      align: "end" as const,
      sideOffset: 8,
      contentClass: "",
      backdrop: true,
      dismissDisabled: false,
      ariaLabel: "Tasks",
    });

    const scope = Vue.effectScope();
    const state = scope.run(() =>
      comp.setup(props, {
        emit: (event, val) => {
          if (event === "update:open") props.open = val;
        },
        expose: () => {},
      }),
    )!;
    state.triggerRef.value = triggerWrap as unknown as HTMLElement;
    state.contentRef.value = contentEl as unknown as HTMLElement;

    expect(state.triggerAttrs.value).toEqual({
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
    });

    props.open = true;
    await Vue.nextTick();
    expect(state.triggerAttrs.value).toEqual({
      "aria-haspopup": "dialog",
      "aria-expanded": "true",
    });

    state.onBackdropClick();
    expect(props.open).toBe(false);
    await Vue.nextTick();
    expect(fakeDoc.activeElement).toBe(triggerBtn);
    expect(triggerBtn.focusCalls.at(-1)).toEqual({ preventScroll: true });

    // dismissDisabled blocks backdrop close
    props.open = true;
    props.dismissDisabled = true;
    await Vue.nextTick();
    state.onBackdropClick();
    expect(props.open).toBe(true);

    scope.stop();
  });

  test("restores focus to first focusable descendant in trigger on Escape", async () => {
    const { fakeDoc, fakeWin } = installFakeDom();
    const { comp } = compileRinPopoverFactory();

    const triggerWrap = new FakeDomElement("span", "trigger-wrap");
    const triggerBtn = new FakeDomElement("button", "trigger-btn");
    triggerWrap.append(triggerBtn);
    const contentEl = new FakeDomElement("div", "popover-content");
    const innerBtn = new FakeDomElement("button", "inner-btn");
    contentEl.append(innerBtn);
    fakeDoc.activeElement = innerBtn;

    const props = Vue.reactive({
      open: true,
      align: "end" as const,
      sideOffset: 8,
      contentClass: "",
      backdrop: false,
      dismissDisabled: false,
      ariaLabel: "Tasks",
    });

    const scope = Vue.effectScope();
    const state = scope.run(() =>
      comp.setup(props, {
        emit: (event, val) => {
          if (event === "update:open") props.open = val;
        },
        expose: () => {},
      }),
    )!;
    state.triggerRef.value = triggerWrap as unknown as HTMLElement;
    state.contentRef.value = contentEl as unknown as HTMLElement;

    fakeWin.dispatch("keydown", { key: "Escape" });
    expect(props.open).toBe(false);
    await Vue.nextTick();
    expect(fakeDoc.activeElement).toBe(triggerBtn);
    expect(triggerBtn.focusCalls.at(-1)).toEqual({ preventScroll: true });

    scope.stop();
  });

  test("restores focus on outside click only when focus was inside popover", async () => {
    const { fakeDoc, fakeWin } = installFakeDom();
    const { comp } = compileRinPopoverFactory();

    const triggerWrap = new FakeDomElement("span", "trigger-wrap");
    const triggerBtn = new FakeDomElement("button", "trigger-btn");
    triggerWrap.append(triggerBtn);
    const contentEl = new FakeDomElement("div", "popover-content");
    const innerBtn = new FakeDomElement("button", "inner-btn");
    contentEl.append(innerBtn);
    const outsideBtn = new FakeDomElement("button", "outside-btn");

    const props = Vue.reactive({
      open: true,
      align: "end" as const,
      sideOffset: 8,
      contentClass: "",
      backdrop: false,
      dismissDisabled: false,
    });

    const scope = Vue.effectScope();
    const state = scope.run(() =>
      comp.setup(props, {
        emit: (event, val) => {
          if (event === "update:open") props.open = val;
        },
        expose: () => {},
      }),
    )!;
    state.triggerRef.value = triggerWrap as unknown as HTMLElement;
    state.contentRef.value = contentEl as unknown as HTMLElement;

    // Case 1: focus was outside -> outside click closes without stealing focus back
    fakeDoc.activeElement = outsideBtn;
    fakeWin.dispatch("pointerdown", { target: outsideBtn });
    expect(props.open).toBe(false);
    await Vue.nextTick();
    expect(fakeDoc.activeElement).toBe(outsideBtn);
    expect(triggerBtn.focusCalls.length).toBe(0);

    // Case 2: focus was inside -> outside click closes and restores focus to trigger
    props.open = true;
    await Vue.nextTick();
    fakeDoc.activeElement = innerBtn;
    fakeWin.dispatch("pointerdown", { target: outsideBtn });
    expect(props.open).toBe(false);
    await Vue.nextTick();
    expect(fakeDoc.activeElement).toBe(triggerBtn);
    expect(triggerBtn.focusCalls.length).toBe(1);

    scope.stop();
  });

  test("falls back to focusable trigger wrapper when no focusable descendant exists", async () => {
    const { fakeDoc, fakeWin } = installFakeDom();
    const { comp } = compileRinPopoverFactory();

    const triggerWrap = new FakeDomElement("span", "trigger-wrap", { tabindex: "0" });
    const contentEl = new FakeDomElement("div", "popover-content");
    fakeDoc.activeElement = null;

    const props = Vue.reactive({
      open: true,
      align: "end" as const,
      sideOffset: 8,
      contentClass: "",
      backdrop: false,
      dismissDisabled: false,
    });

    const scope = Vue.effectScope();
    const state = scope.run(() =>
      comp.setup(props, {
        emit: (event, val) => {
          if (event === "update:open") props.open = val;
        },
        expose: () => {},
      }),
    )!;
    state.triggerRef.value = triggerWrap as unknown as HTMLElement;
    state.contentRef.value = contentEl as unknown as HTMLElement;

    fakeWin.dispatch("keydown", { key: "Escape" });
    expect(props.open).toBe(false);
    await Vue.nextTick();
    expect(fakeDoc.activeElement as FakeDomElement | null).toBe(triggerWrap);

    scope.stop();
  });
});
