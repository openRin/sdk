import { afterEach, describe, expect, test } from "bun:test";
import { encodeLiveCode } from "@openrin/markdown/browser";
import { enhanceProse } from "../../client/enhancer.ts";
import {
  buildLiveSrcdoc,
  enhanceLiveBlocks,
  MAX_LIVE_HEIGHT,
  MIN_LIVE_HEIGHT,
  resetLiveStateForTests,
} from "../../client/prose-live.ts";
import { enhanceProseContainer } from "../../client/prose-preview.ts";
import {
  flushMicrotasks,
  installMockDom,
  MockElement,
  MockIntersectionObserver,
  MockMutationObserver,
} from "./prose-dom-fixture.ts";

class MockIframeEl extends MockElement {
  srcdoc = "";
  isConnected = true;
  contentWindow: { posted: unknown[]; postMessage: (msg: unknown, target: string) => void } = {
    posted: [],
    postMessage(msg: unknown) {
      this.posted.push(msg);
    },
  };
  constructor() {
    super("iframe");
  }
}

class MockStageEl extends MockElement {
  replaceChildren(...nodes: MockElement[]) {
    this.children.length = 0;
    this.append(...nodes);
  }
}

let restoreDom: (() => void) | null = null;

afterEach(() => {
  resetLiveStateForTests();
  restoreDom?.();
  restoreDom = null;
});

describe("buildLiveSrcdoc", () => {
  test("wraps HTML snippet with theme vars, window.rin, and ResizeObserver bridge", () => {
    const html = buildLiveSrcdoc('<div id="box">Hi</div><script>console.log(1)</script>', {
      id: "rin-live-1",
      dark: true,
      vars: {
        "--rin-accent": "#3b82f6",
        "--rin-text": "#f4f4f5",
      },
    });
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('class="dark"');
    expect(html).toContain('data-theme="dark"');
    expect(html).toContain("--rin-accent: #3b82f6;");
    expect(html).toContain("color-scheme: dark;");
    expect(html).toContain('<div id="rin-live-root"><div id="box">Hi</div>');
    expect(html).toContain("window.rin =");
    expect(html).toContain("rin:live:resize");
    expect(html).toContain("rin:live:theme");
    expect(html).toContain("ResizeObserver");
  });

  test("injects bridge inside head for full HTML documents without double-wrapping", () => {
    const full =
      "<!DOCTYPE html><html><head><title>Custom</title></head><body><main>Full</main></body></html>";
    const out = buildLiveSrcdoc(full, {
      id: "rin-live-2",
      dark: false,
      vars: { "--rin-text": "#18181b" },
    });
    expect(out.match(/<!doctype html>/gi)?.length).toBe(1);
    expect(out).toContain("<style data-rin-live-host>");
    expect(out).toContain("<script data-rin-live-host>");
    expect(out).not.toContain('id="rin-live-root"');
    expect(out).toContain("<title>Custom</title>");
    expect(out).toContain("<main>Full</main>");
  });
});

describe("enhanceLiveBlocks", () => {
  test("mounts opaque-origin sandbox iframe, validates postMessage resize, and broadcasts theme", async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;
    const messageListeners: Array<(ev: MessageEvent) => void> = [];
    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document as { createElement: (tag: string) => unknown };
    const origCreate = prevDoc.createElement;
    prevDoc.createElement = (tag: string) => {
      if (tag === "iframe") return new MockIframeEl();
      return origCreate(tag);
    };
    const prevWindow = g.window;
    const prevGcs = g.getComputedStyle;
    g.window = {
      addEventListener: (type: string, fn: (ev: MessageEvent) => void) => {
        if (type === "message") messageListeners.push(fn);
      },
      removeEventListener: (type: string, fn: (ev: MessageEvent) => void) => {
        if (type === "message") {
          const idx = messageListeners.indexOf(fn);
          if (idx !== -1) messageListeners.splice(idx, 1);
        }
      },
    };
    g.getComputedStyle = () => ({
      getPropertyValue: (name: string) => (name === "--rin-accent" ? "#10b981" : ""),
      fontFamily: "Inter, sans-serif",
    });

    const dispatchMsg = (ev: { data: unknown; source: unknown }) => {
      for (const fn of [...messageListeners]) fn(ev as MessageEvent);
    };

    try {
      const figure = env.createElement("figure") as MockElement & { isConnected?: boolean };
      figure.className = "rin-live";
      figure.dataset.rinLive = "1";
      figure.dataset.rinLiveCode = encodeLiveCode("<p>Interactive</p>");
      figure.dataset.rinLiveTitle = "Widget A";
      figure.dataset.rinLiveHeight = "300";
      figure.isConnected = true;

      const stage = new MockStageEl("div");
      stage.className = "rin-live-stage";
      stage.style.minHeight = "300px";
      const fallback = env.createElement("p");
      fallback.className = "rin-live-fallback";
      stage.append(fallback);
      figure.append(stage);
      env.body.append(figure);

      await enhanceLiveBlocks([figure as unknown as HTMLElement]);
      expect(figure.dataset.rinLiveMounted).toBe("1");

      const iframe = stage.children[0] as unknown as MockIframeEl;
      expect(iframe).toBeInstanceOf(MockIframeEl);
      expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
      expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
      expect(iframe.getAttribute("title")).toBe("Widget A");
      expect(iframe.style.height).toBe("300px");
      expect(iframe.srcdoc).toContain("<p>Interactive</p>");
      expect(iframe.srcdoc).toContain("--rin-accent: #10b981;");

      // Reject mismatched source
      dispatchMsg({
        source: {},
        data: { type: "rin:live:resize", id: "rin-live-1", height: 420 },
      });
      expect(iframe.style.height).toBe("300px");

      // Reject mismatched id
      dispatchMsg({
        source: iframe.contentWindow,
        data: { type: "rin:live:resize", id: "wrong-id", height: 420 },
      });
      expect(iframe.style.height).toBe("300px");

      // Accept valid resize & clear minHeight
      dispatchMsg({
        source: iframe.contentWindow,
        data: { type: "rin:live:resize", id: "rin-live-1", height: 420 },
      });
      expect(iframe.style.height).toBe("420px");
      expect(stage.style.minHeight).toBe("");

      // Clamp upper and lower bounds
      dispatchMsg({
        source: iframe.contentWindow,
        data: { type: "rin:live:resize", id: "rin-live-1", height: 99999 },
      });
      expect(iframe.style.height).toBe(`${MAX_LIVE_HEIGHT}px`);

      dispatchMsg({
        source: iframe.contentWindow,
        data: { type: "rin:live:resize", id: "rin-live-1", height: 10 },
      });
      expect(iframe.style.height).toBe(`${MIN_LIVE_HEIGHT}px`);

      // Theme broadcast via MutationObserver
      env.root.classList.add("dark");
      MockMutationObserver.instances[0]?.notify();
      expect(iframe.contentWindow.posted.length).toBe(1);
      expect(iframe.contentWindow.posted[0]).toMatchObject({
        type: "rin:live:theme",
        id: "rin-live-1",
        theme: "dark",
      });

      // Disconnected iframe is pruned before broadcast
      figure.isConnected = false;
      iframe.isConnected = false;
      MockMutationObserver.instances[0]?.notify();
      expect(iframe.contentWindow.posted.length).toBe(1);
    } finally {
      if (prevWindow === undefined) delete g.window;
      else g.window = prevWindow;
      if (prevGcs === undefined) delete g.getComputedStyle;
      else g.getComputedStyle = prevGcs;
    }
  });
});

describe("lazy loading integration", () => {
  test("enhancer and prose-preview load prose-live only when live blocks exist", async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const marker = env.createElement("div");
    marker.dataset.rinProseEnhance = "";
    env.body.append(marker);

    const prose = env.createElement("div");
    prose.className = "rin-prose";
    env.body.append(prose);

    let liveLoads = 0;
    let mountedCount = 0;
    const loadLive = async () => {
      liveLoads += 1;
      return {
        enhanceLiveBlocks: async (els: readonly HTMLElement[]) => {
          mountedCount += els.length;
        },
      };
    };

    enhanceProse({ loadLive });
    await flushMicrotasks();
    expect(liveLoads).toBe(0);

    await enhanceProseContainer(prose as unknown as HTMLElement, { loadLive });
    expect(liveLoads).toBe(0);

    const figure = env.createElement("figure");
    figure.className = "rin-live";
    figure.dataset.rinLive = "1";
    prose.append(figure);

    enhanceProse({ loadLive });
    MockIntersectionObserver.instances[0]?.trigger([figure]);
    await flushMicrotasks(4);
    expect(liveLoads).toBe(1);
    expect(mountedCount).toBe(1);

    await enhanceProseContainer(prose as unknown as HTMLElement, { loadLive });
    expect(liveLoads).toBe(2);
    expect(mountedCount).toBe(2);
  });
});
