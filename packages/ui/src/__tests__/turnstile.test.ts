import { afterEach, describe, expect, mock, test } from "bun:test";
import { createTurnstileWidget } from "../dom/turnstile.ts";

class FakeNode {}

class FakeElement extends FakeNode {
  tagName: string;
  className = "";
  src = "";
  async = false;
  defer = false;
  hidden = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: Array<FakeElement | string> = [];
  parentNode: FakeElement | null = null;
  private attrMap = new Map<string, string>();
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toLowerCase();
  }

  get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.tagName === "html" || cur.tagName === "body" || cur.tagName === "head") return true;
      cur = cur.parentNode;
    }
    return false;
  }

  setAttribute(key: string, value: string): void {
    this.attrMap.set(key, String(value));
    if (key === "class") this.className = String(value);
    if (key === "hidden") this.hidden = true;
    if (key.startsWith("data-")) {
      const camel = key.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = String(value);
    }
  }

  hasAttribute(key: string): boolean {
    return this.attrMap.has(key);
  }

  removeAttribute(key: string): void {
    this.attrMap.delete(key);
    if (key === "hidden") this.hidden = false;
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node !== "string") {
        node.remove();
        node.parentNode = this;
      }
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    for (const child of this.children) {
      if (typeof child !== "string") child.parentNode = null;
    }
    this.children = [];
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== fn),
    );
  }

  dispatch(type: string): void {
    const event = {
      type,
      target: this,
      preventDefault() {},
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(event);
    }
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (typeof child === "string") continue;
        if (selector === "script[src]" && child.tagName === "script" && child.src) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

const savedGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  Node: globalThis.Node,
  MutationObserver: globalThis.MutationObserver,
  getComputedStyle: globalThis.getComputedStyle,
};

function setupDomEnv() {
  const html = new FakeElement("html");
  const head = new FakeElement("head");
  const body = new FakeElement("body");
  html.append(head, body);

  const observerCallbacks: Array<() => void> = [];

  class FakeMutationObserver {
    private cb: () => void;
    disconnected = false;
    constructor(cb: () => void) {
      this.cb = cb;
      observerCallbacks.push(() => {
        if (!this.disconnected) this.cb();
      });
    }
    observe(): void {}
    disconnect(): void {
      this.disconnected = true;
    }
  }

  const fakeWin: Record<string, unknown> = {};
  const fakeDoc = {
    documentElement: html,
    head,
    body,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    querySelectorAll: (selector: string) => html.querySelectorAll(selector),
  };

  Object.assign(globalThis, {
    window: fakeWin,
    document: fakeDoc,
    Node: FakeNode,
    MutationObserver: FakeMutationObserver,
    getComputedStyle: (el: FakeElement) => ({
      display: el.style.display ?? "block",
      visibility: el.style.visibility ?? "visible",
    }),
  });

  return {
    head,
    body,
    fakeWin,
    flushObservers: () => {
      for (const fn of [...observerCallbacks]) fn();
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  Object.assign(globalThis, savedGlobals);
});

describe("createTurnstileWidget", () => {
  test("recovers from script load error on subsequent retry and clears poisoned script tag", async () => {
    const { head, body, fakeWin } = setupDomEnv();
    const tokens: string[] = [];
    const widget = createTurnstileWidget("site-key-1", (t) => tokens.push(t), {
      retryLabel: "Retry verification",
    });
    body.append(widget.element as unknown as FakeElement);

    const firstScript = head.children.find(
      (c): c is FakeElement => c instanceof FakeElement && c.tagName === "script",
    );
    expect(firstScript).toBeDefined();
    firstScript!.dispatch("error");
    await flush();

    // Failed script tag must be removed and retry control rendered.
    expect(head.children).toHaveLength(0);
    expect((widget.element as unknown as FakeElement).dataset.state).toBe("error");
    const retryBtn = (widget.element as unknown as FakeElement).children[0] as FakeElement;
    expect(retryBtn.tagName).toBe("button");

    const renderMock = mock((_container: HTMLElement, opts: Record<string, unknown>) => {
      (opts.callback as (t: string) => void)("tok-ok");
      return "wid-1";
    });

    retryBtn.dispatch("click");
    const secondScript = head.children.find(
      (c): c is FakeElement => c instanceof FakeElement && c.tagName === "script",
    );
    expect(secondScript).toBeDefined();
    fakeWin.turnstile = {
      render: renderMock,
      reset: mock(() => {}),
      remove: mock(() => {}),
    };
    secondScript!.dispatch("load");
    await flush();

    expect(renderMock).toHaveBeenCalledTimes(1);
    expect(tokens).toEqual(["tok-ok"]);
    expect((widget.element as unknown as FakeElement).dataset.state).toBe("ready");
  });

  test("defers api.render while container is detached or hidden and renders once visible", async () => {
    const { body, fakeWin, flushObservers } = setupDomEnv();
    const renderMock = mock(() => "wid-2");
    const readyMock = mock((cb: () => void) => cb());
    fakeWin.turnstile = {
      render: renderMock,
      reset: mock(() => {}),
      remove: mock(() => {}),
      ready: readyMock,
    };

    const hostPanel = new FakeElement("div");
    hostPanel.hidden = true;
    const widget = createTurnstileWidget("site-key-2", () => {});
    hostPanel.append(widget.element as unknown as FakeElement);
    await flush();

    // Detached and hidden: must NOT call turnstile.render yet.
    expect(readyMock).toHaveBeenCalledTimes(1);
    expect(renderMock).not.toHaveBeenCalled();

    // Attach to body while still hidden: still must NOT render.
    body.append(hostPanel);
    flushObservers();
    expect(renderMock).not.toHaveBeenCalled();

    // Become visible: MutationObserver triggers render immediately.
    hostPanel.hidden = false;
    flushObservers();
    expect(renderMock).toHaveBeenCalledTimes(1);
    expect((widget.element as unknown as FakeElement).dataset.state).toBe("rendered");
  });

  test("handles api.render failure and recovers on reset()", async () => {
    const { body, fakeWin } = setupDomEnv();
    let shouldThrow = true;
    const renderMock = mock(() => {
      if (shouldThrow) throw new Error("Turnstile render error");
      return "wid-3";
    });
    const resetMock = mock(() => {});
    fakeWin.turnstile = {
      render: renderMock,
      reset: resetMock,
      remove: mock(() => {}),
    };

    const widget = createTurnstileWidget("site-key-3", () => {});
    body.append(widget.element as unknown as FakeElement);
    await flush();

    expect(renderMock).toHaveBeenCalledTimes(1);
    expect((widget.element as unknown as FakeElement).dataset.state).toBe("error");

    // First reset re-mounts because widgetId was null.
    shouldThrow = false;
    widget.reset();
    await flush();
    expect(renderMock).toHaveBeenCalledTimes(2);
    expect((widget.element as unknown as FakeElement).dataset.state).toBe("rendered");

    // Subsequent reset calls turnstile.reset(widgetId).
    widget.reset();
    expect(resetMock).toHaveBeenCalledWith("wid-3");
  });

  test("destroy removes mounted widget and suppresses late script resolution", async () => {
    const { head, body, fakeWin } = setupDomEnv();
    const renderMock = mock(() => "wid-4");
    const removeMock = mock(() => {});
    const widget = createTurnstileWidget("site-key-4", () => {});
    body.append(widget.element as unknown as FakeElement);

    widget.destroy();
    const script = head.children.find(
      (c): c is FakeElement => c instanceof FakeElement && c.tagName === "script",
    );
    fakeWin.turnstile = {
      render: renderMock,
      reset: mock(() => {}),
      remove: removeMock,
    };
    script!.dispatch("load");
    await flush();

    expect(renderMock).not.toHaveBeenCalled();

    // Mounted widget remove check.
    const widget2 = createTurnstileWidget("site-key-4", () => {});
    body.append(widget2.element as unknown as FakeElement);
    await flush();
    expect(renderMock).toHaveBeenCalledTimes(1);
    widget2.destroy();
    expect(removeMock).toHaveBeenCalledWith("wid-4");
  });
});
