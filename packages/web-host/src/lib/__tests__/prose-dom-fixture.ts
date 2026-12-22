export class MockElement {
  readonly tagName: string;
  readonly dataset: Record<string, string | undefined> = {};
  readonly children: MockElement[] = [];
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Set<(ev?: unknown) => void>>();
  parentElement: MockElement | null = null;
  textContent = "";
  private rawInnerHtml = "";
  content = { firstElementChild: null as MockElement | null };
  src = "";
  loading = "";
  complete = false;
  naturalWidth = 0;
  width = 0;
  height = 0;
  decode?: () => Promise<void>;
  lastPutImageData: { width: number; height: number; data: Uint8ClampedArray } | null = null;

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  get parentNode(): MockElement | null {
    return this.parentElement;
  }

  get className(): string {
    return [...this.classes].join(" ");
  }

  set className(value: string) {
    this.classes.clear();
    for (const token of value.split(/\s+/)) {
      if (token) this.classes.add(token);
    }
  }

  readonly classList = {
    add: (...names: string[]) => {
      for (const n of names) this.classes.add(n);
    },
    remove: (...names: string[]) => {
      for (const n of names) this.classes.delete(n);
    },
    contains: (name: string) => this.classes.has(name),
  };

  get innerHTML(): string {
    return this.rawInnerHtml;
  }

  set innerHTML(value: string) {
    this.rawInnerHtml = value;
    if (this.tagName === "template") {
      const el = new MockElement("pre");
      const classMatch = value.match(/class="([^"]+)"/);
      if (classMatch?.[1]) el.className = classMatch[1];
      el.innerHTML = value;
      this.content.firstElementChild = el;
    }
  }

  getAttribute(name: string): string | null {
    if (name === "src" && this.src) return this.src;
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "src") this.src = value;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "src") this.src = "";
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const fn =
      typeof listener === "function"
        ? (listener as (ev?: unknown) => void)
        : (ev?: unknown) => listener.handleEvent(ev as Event);
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (typeof listener === "function") {
      this.listeners.get(type)?.delete(listener as (ev?: unknown) => void);
    }
  }

  dispatchEvent(type: string, event?: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(event);
    }
  }

  getContext(type: string) {
    if (this.tagName !== "canvas" || type !== "2d") return null;
    return {
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: (imgData: { width: number; height: number; data: Uint8ClampedArray }) => {
        this.lastPutImageData = imgData;
      },
    };
  }

  appendChild(node: MockElement): MockElement {
    this.append(node);
    return node;
  }

  append(...nodes: MockElement[]): void {
    for (const node of nodes) {
      if (node.parentElement) {
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) node.parentElement.children.splice(idx, 1);
      }
      node.parentElement = this;
      this.children.push(node);
    }
  }

  insertBefore(newNode: MockElement, refNode: MockElement | null): void {
    newNode.parentElement = this;
    const idx = refNode ? this.children.indexOf(refNode) : -1;
    if (idx >= 0) this.children.splice(idx, 0, newNode);
    else this.children.push(newNode);
  }

  replaceWith(next: MockElement): void {
    const parent = this.parentElement;
    if (!parent) return;
    const idx = parent.children.indexOf(this);
    if (idx >= 0) {
      next.parentElement = parent;
      parent.children.splice(idx, 1, next);
      this.parentElement = null;
    }
  }

  remove(): void {
    const parent = this.parentElement;
    if (!parent) return;
    const idx = parent.children.indexOf(this);
    if (idx >= 0) parent.children.splice(idx, 1);
    this.parentElement = null;
  }

  matchesSingle(selector: string): boolean {
    const parts = selector.trim().split(/\s+/);
    const leaf = parts[parts.length - 1] ?? "";
    if (!leaf) return false;
    if (leaf === "code") return this.tagName === "code";
    if (leaf === "img") return this.tagName === "img";
    if (leaf === "table") return this.tagName === "table";
    if (leaf === ".rin-prose") return this.classList.contains("rin-prose");
    if (leaf === "filter" || leaf === "[filter]") return false;
    if (leaf === "[data-rin-prose-enhance]") return "rinProseEnhance" in this.dataset;
    if (leaf === '[data-rin-live="1"]') return this.dataset.rinLive === "1";
    if (leaf === ".rin-live-stage") return this.classList.contains("rin-live-stage");
    if (leaf === "[data-rin-math]") return "rinMath" in this.dataset;
    if (leaf === ".rin-math-inline") return this.classList.contains("rin-math-inline");
    if (leaf === ".rin-math-block") return this.classList.contains("rin-math-block");
    if (leaf === ".katex") return this.classList.contains("katex");
    if (leaf === "pre") return this.tagName === "pre";
    if (leaf === "pre[data-language]") {
      return this.tagName === "pre" && typeof this.dataset.language === "string";
    }
    if (leaf === 'pre[data-language="mermaid"]') {
      return this.tagName === "pre" && this.dataset.language === "mermaid";
    }
    if (leaf === 'img[src*="#"]') {
      return this.tagName === "img" && (this.src || this.attributes.get("src") || "").includes("#");
    }
    if (leaf === 'img[src*="#blurhash="]') {
      return (
        this.tagName === "img" &&
        (this.src || this.attributes.get("src") || "").includes("#blurhash=")
      );
    }
    if (leaf === "img[data-rin-blurhash]") {
      return this.tagName === "img" && typeof this.dataset.rinBlurhash === "string";
    }
    return false;
  }

  private descendants(): MockElement[] {
    const out: MockElement[] = [];
    for (const child of this.children) {
      out.push(child, ...child.descendants());
    }
    return out;
  }

  querySelectorAll(selector: string): MockElement[] {
    const branches = selector.split(",").map((s) => s.trim());
    const matched: MockElement[] = [];
    const seen = new Set<MockElement>();
    for (const el of this.descendants()) {
      if (branches.some((b) => el.matchesSingle(b)) && !seen.has(el)) {
        seen.add(el);
        matched.push(el);
      }
    }
    return matched;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  readonly callback: IntersectionObserverCallback;
  readonly options?: IntersectionObserverInit;
  readonly observed = new Set<Element>();
  readonly unobserved: Element[] = [];
  disconnected = false;

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback;
    this.options = options;
    MockIntersectionObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
    this.unobserved.push(target);
  }

  disconnect(): void {
    this.disconnected = true;
    this.observed.clear();
  }

  trigger(targets: readonly MockElement[], isIntersecting = true): void {
    const entries = targets.map(
      (target) =>
        ({ target: target as unknown as Element, isIntersecting }) as IntersectionObserverEntry,
    );
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}

export class MockMutationObserver {
  static instances: MockMutationObserver[] = [];
  private readonly callback: MutationCallback;
  disconnected = false;

  constructor(callback: MutationCallback) {
    this.callback = callback;
    MockMutationObserver.instances.push(this);
  }

  observe(_target: Node, _options?: MutationObserverInit): void {}

  disconnect(): void {
    this.disconnected = true;
  }

  notify(): void {
    if (!this.disconnected) {
      this.callback([], this as unknown as MutationObserver);
    }
  }
}

export function installMockDom(withIntersectionObserver = true) {
  const prevDoc = globalThis.document;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevIO = globalThis.IntersectionObserver;
  const prevMO = globalThis.MutationObserver;

  MockIntersectionObserver.instances = [];
  MockMutationObserver.instances = [];

  const root = new MockElement("html");
  const body = new MockElement("body");
  root.append(body);

  const doc = {
    documentElement: root,
    body,
    readyState: "complete",
    createElement: (tag: string) => new MockElement(tag),
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    getElementById: (_id: string) => null,
    addEventListener: () => {},
  };

  Object.defineProperty(globalThis, "HTMLElement", { value: MockElement, configurable: true });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
  Object.defineProperty(globalThis, "MutationObserver", {
    value: MockMutationObserver,
    configurable: true,
  });
  Object.defineProperty(globalThis, "IntersectionObserver", {
    value: withIntersectionObserver ? MockIntersectionObserver : undefined,
    configurable: true,
  });

  return {
    root,
    body,
    ioInstances: MockIntersectionObserver.instances,
    moInstances: MockMutationObserver.instances,
    createElement: (tag: string) => new MockElement(tag),
    restore() {
      Object.defineProperty(globalThis, "document", { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, "HTMLElement", { value: prevHtmlEl, configurable: true });
      Object.defineProperty(globalThis, "IntersectionObserver", {
        value: prevIO,
        configurable: true,
      });
      Object.defineProperty(globalThis, "MutationObserver", { value: prevMO, configurable: true });
    },
  };
}

export async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

export function createCodePre(lang: string, codeText: string): MockElement {
  const pre = new MockElement("pre");
  pre.dataset.language = lang;
  const code = new MockElement("code");
  code.textContent = codeText;
  pre.append(code);
  return pre;
}
