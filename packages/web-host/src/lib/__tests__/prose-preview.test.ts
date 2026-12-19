import { afterEach, describe, expect, test } from "bun:test";
import {
  type MermaidLike,
  renderMermaidBlocks,
  resetMermaidStateForTests,
} from "../../client/prose-mermaid.ts";
import { enhanceProseContainer } from "../../client/prose-preview.ts";
import {
  createCodePre,
  flushMicrotasks,
  installMockDom,
  type MockElement,
  MockMutationObserver,
} from "./prose-dom-fixture.ts";

let restoreDom: (() => void) | null = null;
const origCE = globalThis.CustomEvent;

afterEach(() => {
  resetMermaidStateForTests();
  restoreDom?.();
  restoreDom = null;
  if (origCE === undefined) delete (globalThis as Record<string, unknown>).CustomEvent;
  else globalThis.CustomEvent = origCE;
});

function installCustomEvent(): void {
  class FakeCustomEvent {
    type: string;
    detail: unknown;
    cancelable: boolean;
    defaultPrevented = false;
    constructor(type: string, init?: { detail?: unknown; cancelable?: boolean }) {
      this.type = type;
      this.detail = init?.detail;
      this.cancelable = Boolean(init?.cancelable);
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
  }
  globalThis.CustomEvent = FakeCustomEvent as unknown as typeof CustomEvent;
}

describe("enhanceProseContainer", () => {
  test("triggers zero lazy loaders on plain text container", async () => {
    const env = installMockDom(false);
    restoreDom = env.restore;
    const root = env.createElement("div");
    const p = env.createElement("p");
    p.textContent = "Just plain text.";
    root.append(p);

    let loads = 0;
    const bump = async () => {
      loads += 1;
      return {} as never;
    };

    await enhanceProseContainer(root as unknown as HTMLElement, {
      loadBlurhash: bump,
      loadKatex: bump,
      loadKatexCss: bump,
      loadMermaid: bump,
      loadShiki: bump,
      loadLightboxCss: bump,
      loadLightbox: bump,
      loadTableViewerCss: bump,
      loadTableViewer: bump,
    });

    expect(loads).toBe(0);
  });

  test("lazy-loads table viewer only when a table element exists", async () => {
    const env = installMockDom(false);
    restoreDom = env.restore;
    const root = env.createElement("div");
    const table = env.createElement("table");
    root.append(table);
    env.body.append(root);

    const calls: string[] = [];
    await enhanceProseContainer(root as unknown as HTMLElement, {
      loadTableViewerCss: async () => {
        calls.push("table-css");
      },
      loadTableViewer: async () => ({
        enhanceProseTables: () => {
          calls.push("table-js");
        },
      }),
    });

    expect(calls).toEqual(["table-css", "table-js"]);
  });

  test("loads and invokes blurhash, katex (+css), mermaid, shiki, and lightbox previewSrc", async () => {
    const env = installMockDom(false);
    restoreDom = env.restore;
    installCustomEvent();

    const docAny = globalThis.document as unknown as Record<string, unknown>;
    docAny.dispatchEvent = () => true;

    const root = env.createElement("div");

    const img = env.createElement("img");
    img.src =
      "https://img.example/thumb.webp#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj&width=40&height=40";
    img.dataset.rinOriginalSrc = "https://img.example/full.webp";

    const mathEl = env.createElement("span");
    mathEl.className = "rin-math-inline";
    mathEl.dataset.rinMath = "inline";
    mathEl.textContent = "x^2";

    const mermaidPre = createCodePre("mermaid", "graph TD; A-->B;");
    const codePre = createCodePre("ts", "const x = 1;");

    root.append(img, mathEl, mermaidPre, codePre);
    env.body.append(root);

    const calls: string[] = [];
    const opened: Array<{
      items: Array<{ src: string; previewSrc?: string; sourceEl?: unknown }>;
      index: number;
    }> = [];

    await enhanceProseContainer(root as unknown as HTMLElement, {
      loadBlurhash: async () => ({
        hydrateBlurHashImages: (imgs) => {
          calls.push(`blurhash:${Array.from(imgs ?? []).length}`);
        },
      }),
      loadKatexCss: async () => {
        calls.push("katex-css");
      },
      loadKatex: async () => ({
        enhanceMathElements: async (els) => {
          calls.push(`katex:${els.length}`);
        },
      }),
      loadMermaid: async () => ({
        renderMermaidBlocks: async (pres) => {
          calls.push(`mermaid:${pres.length}`);
        },
      }),
      loadShiki: async () => ({
        enhanceCodeBlocks: async (pres) => {
          calls.push(`shiki:${pres.length}`);
        },
      }),
      loadLightboxCss: async () => {
        calls.push("lightbox-css");
      },
      loadLightbox: async () => ({
        collectLightboxGallery: () => ({ items: [], index: 0 }),
        openLightbox: (items, index = 0) => {
          opened.push({ items: [...items], index });
        },
      }),
    });

    expect(calls).toContain("blurhash:1");
    expect(calls).toContain("katex-css");
    expect(calls).toContain("katex:1");
    expect(calls).toContain("mermaid:1");
    expect(calls).toContain("shiki:1");

    // Inline small image dimensions applied from fragment
    expect(img.getAttribute("width")).toBe("40");
    expect(img.getAttribute("height")).toBe("40");

    // Lightbox lazy-loads only on click and passes previewSrc
    expect(opened).toHaveLength(0);
    expect(calls).not.toContain("lightbox-css");
    img.dispatchEvent("click", { preventDefault() {} });
    await flushMicrotasks();
    expect(calls).toContain("lightbox-css");
    expect(opened).toHaveLength(1);
    expect(opened[0]?.items[0]?.src).toBe("https://img.example/full.webp");
    expect(opened[0]?.items[0]?.previewSrc).toBe(img.src);
    expect(opened[0]?.items[0]?.sourceEl).toBe(img);
  });

  test("skips applying DOM mutations when isStale turns true before loader resolves", async () => {
    const env = installMockDom(false);
    restoreDom = env.restore;

    const root = env.createElement("div");
    const mathEl = env.createElement("span");
    mathEl.className = "rin-math-inline";
    mathEl.dataset.rinMath = "inline";
    const mermaidPre = createCodePre("mermaid", "graph TD; A-->B;");
    const codePre = createCodePre("ts", "const a = 1;");
    root.append(mathEl, mermaidPre, codePre);

    let stale = false;
    let applied = 0;

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const promise = enhanceProseContainer(root as unknown as HTMLElement, {
      isStale: () => stale,
      loadKatexCss: () => gate,
      loadKatex: async () => ({
        enhanceMathElements: async () => {
          applied += 1;
        },
      }),
      loadMermaid: async () => {
        await gate;
        return {
          renderMermaidBlocks: async () => {
            applied += 1;
          },
        };
      },
      loadShiki: async () => {
        await gate;
        return {
          enhanceCodeBlocks: async () => {
            applied += 1;
          },
        };
      },
    });

    stale = true;
    release();
    await promise;

    expect(applied).toBe(0);
    expect(mermaidPre.dataset.rinMermaidPending).toBeUndefined();
  });

  test("prunes disconnected mermaid containers before theme re-render", async () => {
    const env = installMockDom(false);
    restoreDom = env.restore;

    const root = env.createElement("div");
    const m1 = createCodePre("mermaid", "graph TD; A-->B;");
    root.append(m1);
    env.body.append(root);

    const renderedIds: string[] = [];
    const mockMermaid: MermaidLike = {
      initialize() {},
      async render(_id, src) {
        renderedIds.push(src);
        return { svg: `<svg>${src}</svg>` };
      },
    };

    await renderMermaidBlocks([m1 as unknown as HTMLElement], {
      loadMermaid: async () => mockMermaid,
    });
    expect(renderedIds).toHaveLength(1);

    // Mark the replaced container as disconnected (e.g. SPA preview re-render)
    const replaced = root.children[0] as MockElement & { isConnected?: boolean };
    replaced.isConnected = false;

    env.root.classList.add("dark");
    for (const obs of MockMutationObserver.instances) {
      obs.notify();
    }
    await flushMicrotasks();

    // Disconnected target was pruned, so no re-render occurred
    expect(renderedIds).toHaveLength(1);
  });
});
