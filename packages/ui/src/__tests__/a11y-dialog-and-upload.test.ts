import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import {
  captureActiveElement,
  getFocusableElements,
  restoreFocus,
  trapDialogFocus,
} from "../composables/useDialogFocus.ts";
import { computeDialogZIndex } from "../composables/useDialogStack.ts";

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
  style: Record<string, string> = {};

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

  compareDocumentPosition(other: FakeDomElement): number {
    const order: FakeDomElement[] = [];
    let root: FakeDomElement = this;
    while (root.parentElement) root = root.parentElement;
    const walk = (node: FakeDomElement) => {
      order.push(node);
      for (const c of node.children) walk(c);
    };
    walk(root);
    const selfIdx = order.indexOf(this);
    const otherIdx = order.indexOf(other);
    if (selfIdx === -1 || otherIdx === -1 || selfIdx === otherIdx) return 0;
    return otherIdx > selfIdx ? 4 : 2;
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
      if (node.tagName === "SELECT" && !node.hasAttribute("disabled") && !node.disabled) {
        return true;
      }
      if (node.tagName === "TEXTAREA" && !node.hasAttribute("disabled") && !node.disabled) {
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
  const body = new FakeDomElement("body", "body");
  const fakeDoc = {
    body,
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
    dispatchKeydown(init: {
      key: string;
      shiftKey?: boolean;
      altKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      isComposing?: boolean;
    }) {
      let defaultPrevented = false;
      let propagationStopped = false;
      const ev = {
        key: init.key,
        shiftKey: init.shiftKey ?? false,
        altKey: init.altKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        metaKey: init.metaKey ?? false,
        isComposing: init.isComposing ?? false,
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          propagationStopped = true;
        },
      };
      for (const fn of [...(listeners.get("keydown") ?? [])]) {
        fn(ev);
      }
      return { defaultPrevented, propagationStopped };
    },
  };
  // @ts-expect-error minimal test global
  globalThis.document = fakeDoc;
  // @ts-expect-error minimal test global
  globalThis.window = fakeWin;
  return { fakeDoc, fakeWin, listeners };
}

function makeKeyEvent(init: {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}) {
  let defaultPrevented = false;
  const event = {
    key: init.key,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    preventDefault() {
      defaultPrevented = true;
    },
  } as unknown as KeyboardEvent;
  return {
    event,
    isDefaultPrevented: () => defaultPrevented,
  };
}

describe("useDialogFocus helpers", () => {
  test("getFocusableElements filters hidden, disabled, negative tabindex, and aria-hidden elements", () => {
    const dialog = new FakeDomElement("div", "dialog", { tabindex: "-1" });
    const closeBtn = new FakeDomElement("button", "close");
    const hiddenFileInput = new FakeDomElement("input", "file", {
      type: "file",
      class: "sr-only",
      tabindex: "-1",
      "aria-hidden": "true",
    });
    const disabledBtn = new FakeDomElement("button", "disabled", { disabled: "" });
    const hiddenWrapper = new FakeDomElement("div", "hidden-wrap", { "aria-hidden": "true" });
    const wrappedBtn = new FakeDomElement("button", "wrapped");
    hiddenWrapper.append(wrappedBtn);
    const hiddenAttrBtn = new FakeDomElement("button", "hidden-attr", { hidden: "" });
    const inertWrapper = new FakeDomElement("div", "inert-wrap", { inert: "" });
    const inertLink = new FakeDomElement("a", "inert-link", { href: "/docs" });
    inertWrapper.append(inertLink);
    const textInput = new FakeDomElement("input", "name", { type: "text" });
    const saveBtn = new FakeDomElement("button", "save");

    dialog.append(
      closeBtn,
      hiddenFileInput,
      disabledBtn,
      hiddenWrapper,
      hiddenAttrBtn,
      inertWrapper,
      textInput,
      saveBtn,
    );

    const focusables = getFocusableElements(dialog as unknown as HTMLElement);
    expect(focusables.map((el) => (el as unknown as FakeDomElement).id)).toEqual([
      "close",
      "name",
      "save",
    ]);
  });

  test("trapDialogFocus wraps Tab and Shift+Tab within dialog and leaves middle navigation native", () => {
    const { fakeDoc } = installFakeDom();
    const dialog = new FakeDomElement("div", "dialog", { tabindex: "-1" });
    const first = new FakeDomElement("button", "first");
    const middle = new FakeDomElement("input", "middle", { type: "text" });
    const last = new FakeDomElement("button", "last");
    const nonTabbableTail = new FakeDomElement("div", "tail", { tabindex: "-1" });
    dialog.append(first, middle, last, nonTabbableTail);

    // Focus on container -> Tab moves to first, Shift+Tab moves to last
    fakeDoc.activeElement = dialog;
    const fromContainerForward = makeKeyEvent({ key: "Tab" });
    expect(trapDialogFocus(fromContainerForward.event, dialog as unknown as HTMLElement)).toBe(
      true,
    );
    expect(fromContainerForward.isDefaultPrevented()).toBe(true);
    expect(fakeDoc.activeElement).toBe(first);

    fakeDoc.activeElement = dialog;
    const fromContainerBack = makeKeyEvent({ key: "Tab", shiftKey: true });
    expect(trapDialogFocus(fromContainerBack.event, dialog as unknown as HTMLElement)).toBe(true);
    expect(fromContainerBack.isDefaultPrevented()).toBe(true);
    expect(fakeDoc.activeElement).toBe(last);

    // Focus on last -> Tab wraps to first
    fakeDoc.activeElement = last;
    const wrapForward = makeKeyEvent({ key: "Tab" });
    expect(trapDialogFocus(wrapForward.event, dialog as unknown as HTMLElement)).toBe(true);
    expect(wrapForward.isDefaultPrevented()).toBe(true);
    expect(fakeDoc.activeElement).toBe(first);

    // Focus on first -> Shift+Tab wraps to last
    const wrapBack = makeKeyEvent({ key: "Tab", shiftKey: true });
    expect(trapDialogFocus(wrapBack.event, dialog as unknown as HTMLElement)).toBe(true);
    expect(wrapBack.isDefaultPrevented()).toBe(true);
    expect(fakeDoc.activeElement).toBe(last);

    // Focus on middle -> Tab is not prevented
    fakeDoc.activeElement = middle;
    const middleTab = makeKeyEvent({ key: "Tab" });
    expect(trapDialogFocus(middleTab.event, dialog as unknown as HTMLElement)).toBe(false);
    expect(middleTab.isDefaultPrevented()).toBe(false);

    // Focus on trailing non-tabbable node -> Tab wraps to first
    fakeDoc.activeElement = nonTabbableTail;
    const tailTab = makeKeyEvent({ key: "Tab" });
    expect(trapDialogFocus(tailTab.event, dialog as unknown as HTMLElement)).toBe(true);
    expect(tailTab.isDefaultPrevented()).toBe(true);
    expect(fakeDoc.activeElement).toBe(first);

    // Modified Tab shortcuts are ignored
    const ctrlTab = makeKeyEvent({ key: "Tab", ctrlKey: true });
    expect(trapDialogFocus(ctrlTab.event, dialog as unknown as HTMLElement)).toBe(false);
    expect(ctrlTab.isDefaultPrevented()).toBe(false);
  });

  test("trapDialogFocus keeps focus on container when dialog has zero focusable children", () => {
    const { fakeDoc } = installFakeDom();
    const dialog = new FakeDomElement("div", "empty-dialog", { tabindex: "-1" });
    fakeDoc.activeElement = null;

    const ev = makeKeyEvent({ key: "Tab" });
    expect(trapDialogFocus(ev.event, dialog as unknown as HTMLElement)).toBe(true);
    expect(ev.isDefaultPrevented()).toBe(true);
    expect(fakeDoc.activeElement as FakeDomElement | null).toBe(dialog);
  });

  test("captureActiveElement and restoreFocus restore connected targets and skip disconnected ones", () => {
    const { fakeDoc } = installFakeDom();
    const trigger = new FakeDomElement("button", "trigger");
    fakeDoc.activeElement = trigger;

    const captured = captureActiveElement();
    expect(captured as unknown).toBe(trigger);

    const inside = new FakeDomElement("button", "inside");
    fakeDoc.activeElement = inside;

    restoreFocus(captured);
    expect(fakeDoc.activeElement).toBe(trigger);
    expect(trigger.focusCalls.at(-1)).toEqual({ preventScroll: true });

    trigger.isConnected = false;
    fakeDoc.activeElement = inside;
    restoreFocus(captured);
    expect(fakeDoc.activeElement).toBe(inside);
  });
});

function compileRinDialogFactory() {
  const componentPath = resolve(import.meta.dir, "../components/RinDialog.vue");
  const source = readFileSync(componentPath, "utf8");
  const { descriptor } = parse(source, { filename: componentPath });
  const compiled = compileScript(descriptor, { id: "rin-dialog-a11y-test" });
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(compiled.content);

  let idSeq = 0;
  const unmountCallbacks: Array<() => void> = [];
  const runtime: Record<string, unknown> = {
    X: {},
    ...Vue,
    useId: () => `rin-test-id-${++idSeq}`,
    onBeforeUnmount: (fn: () => void) => {
      unmountCallbacks.push(fn);
    },
    computeDialogZIndex,
    captureActiveElement,
    restoreFocus,
    trapDialogFocus,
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
        open: boolean;
        title: string;
        description?: string;
        size?: "sm" | "md" | "lg";
        topLayer?: boolean;
        closeLabel?: string;
      },
      ctx: { emit: (e: string, v: boolean) => void; expose: () => void },
    ) => {
      contentRef: Vue.Ref<HTMLElement | null>;
      close: () => void;
    };
  };
  return { source, descriptor, unmountCallbacks, comp: factory(...Object.values(runtime)) };
}

describe("RinDialog accessibility integration", () => {
  test("template binds closeLabel prop (default 'Close') and modal ARIA attributes", () => {
    const { descriptor } = compileRinDialogFactory();
    const tpl = descriptor.template?.content ?? "";
    expect(tpl).toContain('role="dialog"');
    expect(tpl).toContain('aria-modal="true"');
    expect(tpl).toContain('tabindex="-1"');
    expect(tpl).toContain(':aria-label="props.closeLabel"');
    expect(tpl).not.toContain('aria-label="Close"');
  });

  test("moves initial focus into dialog, traps Tab/Shift+Tab for top dialog, and restores focus on close", async () => {
    const { fakeDoc, fakeWin } = installFakeDom();
    const { comp } = compileRinDialogFactory();

    const triggerA = new FakeDomElement("button", "trigger-a");
    fakeDoc.activeElement = triggerA;

    const dialogEl = new FakeDomElement("div", "dialog-a", { tabindex: "-1" });
    const closeBtn = new FakeDomElement("button", "close-a");
    const submitBtn = new FakeDomElement("button", "submit-a");
    dialogEl.append(closeBtn, submitBtn);

    const emitted: boolean[] = [];
    const props = Vue.reactive({
      open: false,
      title: "Edit",
      size: "md" as const,
      topLayer: false,
      closeLabel: "Close",
    });

    const scope = Vue.effectScope();
    const state = scope.run(() =>
      comp.setup(props, {
        emit: (event, val) => {
          if (event === "update:open") {
            emitted.push(val);
            props.open = val;
          }
        },
        expose: () => {},
      }),
    )!;

    // Initial closed mount should not touch focus or listeners
    expect(fakeDoc.activeElement).toBe(triggerA);

    // Open dialog
    state.contentRef.value = dialogEl as unknown as HTMLElement;
    props.open = true;
    await Vue.nextTick();
    await Vue.nextTick();
    expect(fakeDoc.activeElement).toBe(dialogEl);

    // Tab enters first focusable, wraps at last, Shift+Tab wraps back
    const tab1 = fakeWin.dispatchKeydown({ key: "Tab" });
    expect(tab1.defaultPrevented).toBe(true);
    expect(fakeDoc.activeElement).toBe(closeBtn);

    fakeDoc.activeElement = submitBtn;
    const tabWrap = fakeWin.dispatchKeydown({ key: "Tab" });
    expect(tabWrap.defaultPrevented).toBe(true);
    expect(fakeDoc.activeElement).toBe(closeBtn);

    const shiftWrap = fakeWin.dispatchKeydown({ key: "Tab", shiftKey: true });
    expect(shiftWrap.defaultPrevented).toBe(true);
    expect(fakeDoc.activeElement).toBe(submitBtn);

    // Open stacked dialog B from submitBtn inside dialog A
    const dialogBEl = new FakeDomElement("div", "dialog-b", { tabindex: "-1" });
    const closeB = new FakeDomElement("button", "close-b");
    dialogBEl.append(closeB);
    const propsB = Vue.reactive({
      open: true,
      title: "Confirm",
      size: "sm" as const,
      topLayer: true,
      closeLabel: "关闭",
    });
    const scopeB = Vue.effectScope();
    const stateB = scopeB.run(() =>
      comp.setup(propsB, {
        emit: (event, val) => {
          if (event === "update:open") propsB.open = val;
        },
        expose: () => {},
      }),
    )!;
    stateB.contentRef.value = dialogBEl as unknown as HTMLElement;
    await Vue.nextTick();
    await Vue.nextTick();
    expect(fakeDoc.activeElement).toBe(dialogBEl);

    // Tab is trapped inside dialog B (topmost), not dialog A
    const tabB = fakeWin.dispatchKeydown({ key: "Tab" });
    expect(tabB.defaultPrevented).toBe(true);
    expect(fakeDoc.activeElement).toBe(closeB);

    // Escape closes only dialog B and restores focus to submitBtn inside dialog A
    const escB = fakeWin.dispatchKeydown({ key: "Escape" });
    expect(escB.propagationStopped).toBe(true);
    expect(propsB.open).toBe(false);
    expect(props.open).toBe(true);
    await Vue.nextTick();
    expect(fakeDoc.activeElement).toBe(submitBtn);

    // Close dialog A and verify focus returns to triggerA
    const escA = fakeWin.dispatchKeydown({ key: "Escape" });
    expect(escA.propagationStopped).toBe(true);
    expect(props.open).toBe(false);
    expect(emitted).toEqual([false]);
    await Vue.nextTick();
    expect(fakeDoc.activeElement).toBe(triggerA);

    scopeB.stop();
    scope.stop();
  });

  test("preserves child focus if focus is already inside dialog when opening", async () => {
    const { fakeDoc } = installFakeDom();
    const { comp } = compileRinDialogFactory();

    const dialogEl = new FakeDomElement("div", "dialog", { tabindex: "-1" });
    const childInput = new FakeDomElement("input", "child-input", { type: "text" });
    dialogEl.append(childInput);
    fakeDoc.activeElement = childInput;

    const props = Vue.reactive({
      open: true,
      title: "Focused Child",
      size: "md" as const,
      topLayer: false,
      closeLabel: "Close",
    });

    const scope = Vue.effectScope();
    const state = scope.run(() =>
      comp.setup(props, {
        emit: () => {},
        expose: () => {},
      }),
    )!;
    state.contentRef.value = dialogEl as unknown as HTMLElement;
    await Vue.nextTick();
    await Vue.nextTick();

    expect(fakeDoc.activeElement).toBe(childInput);
    scope.stop();
  });

  test("restores focus when unmounted while open", async () => {
    const { fakeDoc, listeners } = installFakeDom();
    const { comp, unmountCallbacks } = compileRinDialogFactory();

    const trigger = new FakeDomElement("button", "unmount-trigger");
    fakeDoc.activeElement = trigger;

    const dialogEl = new FakeDomElement("div", "dialog", { tabindex: "-1" });
    const props = Vue.reactive({
      open: true,
      title: "Unmount Test",
      size: "md" as const,
      topLayer: false,
      closeLabel: "Close",
    });

    const scope = Vue.effectScope();
    const state = scope.run(() =>
      comp.setup(props, {
        emit: () => {},
        expose: () => {},
      }),
    )!;
    state.contentRef.value = dialogEl as unknown as HTMLElement;
    await Vue.nextTick();
    await Vue.nextTick();
    expect(fakeDoc.activeElement).toBe(dialogEl);
    expect(listeners.get("keydown")?.size).toBe(1);

    for (const fn of unmountCallbacks) fn();
    scope.stop();
    expect(fakeDoc.activeElement).toBe(trigger);
    expect(listeners.get("keydown")?.size ?? 0).toBe(0);
  });
});

describe("Hidden file input accessibility in upload components", () => {
  test("RinFileUpload marks hidden input tabindex='-1' and aria-hidden='true' while preserving openPicker click", () => {
    const componentPath = resolve(import.meta.dir, "../components/RinFileUpload.vue");
    const source = readFileSync(componentPath, "utf8");
    const { descriptor } = parse(source, { filename: componentPath });
    const tpl = descriptor.template?.content ?? "";

    expect(tpl).toMatch(/<input[\s\S]*?type="file"[\s\S]*?tabindex="-1"/);
    expect(tpl).toMatch(/<input[\s\S]*?type="file"[\s\S]*?aria-hidden="true"/);
    expect(tpl).toContain('role="button"');
    expect(tpl).toContain('tabindex="0"');
    expect(tpl).toContain('@keydown.enter.prevent="openPicker"');
    expect(tpl).toContain('@keydown.space.prevent="openPicker"');

    const compiled = compileScript(descriptor, { id: "rin-file-upload-test" });
    const js = new Bun.Transpiler({ loader: "ts" }).transformSync(compiled.content);
    const runtime: Record<string, unknown> = {
      FileText: {},
      UploadCloud: {},
      X: {},
      RinButton: {},
      ...Vue,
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
    const comp = new Function(...Object.keys(runtime), body)(...Object.values(runtime)) as {
      setup: (
        props: { disabled: boolean; loading: boolean },
        ctx: { emit: () => void; expose: () => void },
      ) => {
        inputRef: Vue.Ref<{ click: () => void } | null>;
        openPicker: () => void;
      };
    };

    const props = Vue.reactive({ disabled: false, loading: false });
    const scope = Vue.effectScope();
    const state = scope.run(() => comp.setup(props, { emit: () => {}, expose: () => {} }))!;
    let clicked = 0;
    state.inputRef.value = {
      click: () => {
        clicked += 1;
      },
    };
    state.openPicker();
    expect(clicked).toBe(1);
    props.disabled = true;
    state.openPicker();
    expect(clicked).toBe(1);
    scope.stop();
  });

  test("RinAvatarUpload marks hidden file input tabindex='-1' and aria-hidden='true'", () => {
    const componentPath = resolve(import.meta.dir, "../components/RinAvatarUpload.vue");
    const source = readFileSync(componentPath, "utf8");
    const { descriptor } = parse(source, { filename: componentPath });
    const tpl = descriptor.template?.content ?? "";

    expect(tpl).toMatch(/<input[\s\S]*?type="file"[\s\S]*?tabindex="-1"/);
    expect(tpl).toMatch(/<input[\s\S]*?type="file"[\s\S]*?aria-hidden="true"/);
    expect(tpl).toContain('@click="triggerFilePicker"');
  });

  test("RinAvatarUpload does not set type='url' so relative paths like /blob/... pass form validation", () => {
    const componentPath = resolve(import.meta.dir, "../components/RinAvatarUpload.vue");
    const source = readFileSync(componentPath, "utf8");
    const { descriptor } = parse(source, { filename: componentPath });
    const tpl = descriptor.template?.content ?? "";

    const rinInputMatch = tpl.match(/<RinInput\b[^>]*>/);
    expect(rinInputMatch).not.toBeNull();
    expect(rinInputMatch?.[0]).not.toMatch(/\btype\s*=\s*["']url["']/);
  });

  test("RinSelect accepts optional ariaLabel prop and binds it to combobox button", () => {
    const componentPath = resolve(import.meta.dir, "../components/RinSelect.vue");
    const source = readFileSync(componentPath, "utf8");
    const { descriptor } = parse(source, { filename: componentPath });
    const script = descriptor.scriptSetup?.content ?? "";
    const tpl = descriptor.template?.content ?? "";

    expect(script).toContain("ariaLabel?: string;");
    expect(tpl).toMatch(/role="combobox"[\s\S]*?:aria-label="props\.ariaLabel"/);
  });
});
