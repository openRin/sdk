import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  enhanceProseTables,
  openTableViewer,
  resolveTableViewerLabels,
} from "../dom/table-viewer.ts";

class FakeNode {}

class FakeEl extends FakeNode {
  tagName: string;
  className = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  private attrMap = new Map<string, string>();
  attributes = {
    [Symbol.iterator]: () =>
      Array.from(this.attrMap.entries(), ([name, value]) => ({ name, value })).values(),
  };
  children: Array<FakeEl | string> = [];
  parentNode: FakeEl | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  open = false;
  focused = false;
  private _text = "";

  get textContent(): string {
    return (
      this._text || this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("")
    );
  }

  set textContent(v: string) {
    this._text = v;
  }

  constructor(tag: string) {
    super();
    this.tagName = tag.toLowerCase();
  }

  get parentElement(): FakeEl | null {
    return this.parentNode;
  }

  setAttribute(k: string, v: string) {
    this.attrMap.set(k, v);
    if (k === "class") this.className = v;
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = v;
    }
  }

  getAttribute(k: string): string | null {
    return this.attrMap.get(k) ?? null;
  }

  removeAttribute(k: string) {
    this.attrMap.delete(k);
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      delete this.dataset[camel];
    }
  }

  append(...nodes: Array<FakeEl | string>) {
    for (const n of nodes) {
      if (typeof n !== "string") {
        if (n.parentNode) {
          n.parentNode.children = n.parentNode.children.filter((c) => c !== n);
        }
        n.parentNode = this;
      }
      this.children.push(n);
    }
  }

  insertBefore(newNode: FakeEl, refNode: FakeEl) {
    const idx = this.children.indexOf(refNode);
    newNode.parentNode = this;
    if (idx === -1) this.children.push(newNode);
    else this.children.splice(idx, 0, newNode);
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }

  cloneNode(deep = false): FakeEl {
    const copy = new FakeEl(this.tagName);
    copy.className = this.className;
    copy.dataset = { ...this.dataset };
    copy.style = { ...this.style };
    copy.textContent = this.textContent;
    for (const [k, v] of this.attrMap.entries()) copy.attrMap.set(k, v);
    if (deep) {
      for (const child of this.children) {
        copy.append(typeof child === "string" ? child : child.cloneNode(true));
      }
    }
    return copy;
  }

  addEventListener(type: string, fn: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((l) => l !== fn),
    );
  }

  dispatchEvent(type: string, ev: Record<string, unknown> = {}) {
    const event = {
      type,
      target: this,
      preventDefault() {},
      stopPropagation() {},
      ...ev,
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
  }

  focus() {
    this.focused = true;
  }

  showModal() {
    this.open = true;
  }

  close() {
    this.open = false;
    this.dispatchEvent("close");
  }

  closest(selector: string): FakeEl | null {
    const classes = selector
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.startsWith("."))
      .map((s) => s.slice(1));
    let cur: FakeEl | null = this;
    while (cur) {
      const clsList = cur.className.split(/\s+/);
      if (classes.some((c) => clsList.includes(c))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (node: FakeEl) => {
      for (const c of node.children) {
        if (typeof c === "string") continue;
        if (
          (selector.startsWith(".") && c.className.split(/\s+/).includes(selector.slice(1))) ||
          c.tagName === selector.toLowerCase()
        ) {
          out.push(c);
        }
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function installDom(lang = "en") {
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const body = new FakeEl("body");
  const trigger = new FakeEl("button");
  const doc = {
    documentElement: { lang },
    body,
    activeElement: trigger,
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).document = doc;
  return {
    body,
    trigger,
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).Node = prevNode;
    },
  };
}

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe("table-viewer", () => {
  test("resolves localized labels", () => {
    expect(resolveTableViewerLabels("zh-CN").expand).toBe("全屏查看表格");
    expect(resolveTableViewerLabels("zh-TW").expand).toBe("全螢幕檢視表格");
    expect(resolveTableViewerLabels("ja").expand).toBe("テーブルを全画面表示");
    expect(resolveTableViewerLabels("en", { expand: "Open" }).expand).toBe("Open");
  });

  test("wraps tables idempotently and opens fullscreen modal on expand click", () => {
    const dom = installDom("en");
    restore = dom.restore;

    const prose = new FakeEl("div");
    prose.className = "rin-prose";
    const table = new FakeEl("table");
    const caption = new FakeEl("caption");
    caption.textContent = "Metrics";
    const tr = new FakeEl("tr");
    const td = new FakeEl("td");
    td.textContent = "42";
    td.setAttribute("onclick", "alert(1)");
    const script = new FakeEl("script");
    td.append(script);
    tr.append(td);
    table.append(caption, tr);
    prose.append(table);
    dom.body.append(prose);

    enhanceProseTables(prose as unknown as ParentNode);
    enhanceProseTables(prose as unknown as ParentNode);

    const blocks = prose.querySelectorAll(".rin-table-block");
    expect(blocks).toHaveLength(1);
    const btn = blocks[0]!.querySelector(".rin-table-expand-btn")!;
    expect(btn.getAttribute("aria-label")).toBe("Expand table");

    btn.dispatchEvent("click");
    const dialog = dom.body.querySelector(".rin-table-dialog")!;
    expect(dialog).toBeTruthy();
    expect(dialog.open).toBe(true);
    expect(dom.body.style.overflow).toBe("hidden");
    expect(dialog.querySelector(".rin-table-modal-title")?.textContent).toBe("Metrics");
    expect(dialog.querySelector(".rin-table-modal-dims")?.textContent).toBe("1 × 1");

    // Sanitized cloned table strips inline event handlers and <script>
    const clonedTd = dialog.querySelector("td")!;
    expect(clonedTd.getAttribute("onclick")).toBeNull();
    expect(dialog.querySelector("script")).toBeNull();

    // Backdrop click closes dialog and restores focus + body overflow
    dialog.dispatchEvent("click", { target: dialog });
    expect(dom.body.querySelector(".rin-table-dialog")).toBeNull();
    expect(dom.body.style.overflow).toBe("");
    expect(dom.trigger.focused).toBe(true);
  });

  test("openTableViewer close button and handle.close() clean up cleanly", () => {
    const dom = installDom("zh-CN");
    restore = dom.restore;

    const table = new FakeEl("table");
    const handle = openTableViewer(table as unknown as HTMLTableElement);
    expect(dom.body.querySelector(".rin-table-dialog")).toBeTruthy();
    handle.close();
    expect(dom.body.querySelector(".rin-table-dialog")).toBeNull();
  });

  test("table-viewer styles show expand button only on hover, focus-visible, or touch devices", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/table-viewer.less"), "utf8");
    const blockMatch = css.match(/\.rin-table-block\s*\{([\s\S]*?)\n\}/);
    expect(blockMatch).not.toBeNull();
    expect(blockMatch?.[1]).toContain("&:hover .rin-table-expand-btn");
    expect(blockMatch?.[1]).not.toContain(":focus-within");

    const btnMatch = css.match(/^\.rin-table-expand-btn\s*\{([\s\S]*?)\n\}/m);
    expect(btnMatch).not.toBeNull();
    expect(btnMatch?.[1]).toContain("opacity: 0;");
    expect(btnMatch?.[1]).toContain("pointer-events: none;");
    expect(btnMatch?.[1]).toMatch(
      /&:hover,\s*&:focus-visible\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/,
    );

    expect(css).toMatch(
      /@media\s*\(hover:\s*none\),\s*\(pointer:\s*coarse\)\s*\{\s*\.rin-table-expand-btn\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/,
    );
  });
});
