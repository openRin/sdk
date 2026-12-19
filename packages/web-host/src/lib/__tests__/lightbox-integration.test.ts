import { afterEach, describe, expect, test } from "bun:test";
import { enhanceProse } from "../../client/enhancer.ts";

class MiniEl {
  tagName: string;
  className = "";
  dataset: Record<string, string | undefined> = {};
  style: Record<string, string> = {};
  src = "";
  currentSrc = "";
  alt = "";
  parent: MiniEl | null = null;
  children: MiniEl[] = [];
  listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toLowerCase();
  }
  append(...nodes: MiniEl[]) {
    for (const n of nodes) {
      n.parent = this;
      this.children.push(n);
    }
  }
  addEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  click() {
    let prevented = false;
    const ev = {
      preventDefault() {
        prevented = true;
      },
      get defaultPrevented() {
        return prevented;
      },
    };
    for (const fn of this.listeners.get("click") ?? []) fn(ev);
  }
  closest(sel: string): MiniEl | null {
    const wantsProse = sel.includes(".rin-prose");
    const wantsGroup = sel.includes("[data-rin-lightbox-group]");
    let cur: MiniEl | null = this;
    while (cur) {
      if (wantsProse && cur.className.split(/\s+/).includes("rin-prose")) return cur;
      if (wantsGroup && "rinLightboxGroup" in cur.dataset) return cur;
      cur = cur.parent;
    }
    return null;
  }
  querySelectorAll(sel: string): MiniEl[] {
    const out: MiniEl[] = [];
    const walk = (node: MiniEl) => {
      for (const c of node.children) {
        if (sel.includes("img") && c.tagName === "img") out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

const origDoc = globalThis.document;
const origCE = globalThis.CustomEvent;

afterEach(() => {
  if (origDoc === undefined) delete (globalThis as Record<string, unknown>).document;
  else
    Object.defineProperty(globalThis, "document", {
      value: origDoc,
      configurable: true,
      writable: true,
    });
  if (origCE === undefined) delete (globalThis as Record<string, unknown>).CustomEvent;
  else globalThis.CustomEvent = origCE;
});

function setupEnhancerDoc(options: { customAttr?: boolean; cancelEvent?: boolean } = {}) {
  const marker = new MiniEl("div");
  marker.dataset.rinProseEnhance = "1";
  marker.dataset.hasImages = "1";

  const prose = new MiniEl("div");
  prose.className = "rin-prose";
  const img1 = new MiniEl("img");
  img1.src = "https://img.example/1.webp";
  img1.alt = "One";
  const img2 = new MiniEl("img");
  img2.src = "https://img.example/2.webp";
  img2.alt = "Two";
  prose.append(img1, img2);

  const group = new MiniEl("article");
  group.dataset.rinLightboxGroup = "1";
  const m1Img = new MiniEl("img");
  m1Img.src = "https://img.example/m1.webp";
  const m2Img = new MiniEl("img");
  m2Img.src = "https://img.example/m2.webp";
  group.append(m1Img, m2Img);

  const legacyThemeBox = new MiniEl("article");
  legacyThemeBox.className = "classic-moment-item shiue-moment-item";
  const l1Img = new MiniEl("img");
  l1Img.src = "https://img.example/l1.webp";
  const l2Img = new MiniEl("img");
  l2Img.src = "https://img.example/l2.webp";
  legacyThemeBox.append(l1Img, l2Img);

  const dispatched: Array<{ type: string; detail: unknown }> = [];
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

  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      documentElement: {
        hasAttribute: (name: string) =>
          Boolean(options.customAttr && name === "data-rin-custom-lightbox"),
      },
      querySelector: (sel: string) => (sel === "[data-rin-prose-enhance]" ? marker : null),
      querySelectorAll: (sel: string) => {
        if (sel.includes(".rin-prose img")) return [img1, img2, m1Img, m2Img, l1Img, l2Img];
        return [];
      },
      dispatchEvent(ev: FakeCustomEvent) {
        dispatched.push({ type: ev.type, detail: ev.detail });
        if (options.cancelEvent) ev.preventDefault();
        return !ev.defaultPrevented;
      },
    },
  });

  return { img1, img2, m1Img, m2Img, l1Img, dispatched };
}

describe("enhancer shared lightbox delegation", () => {
  test("lazy-loads lightbox only on click and groups images by container", async () => {
    const { img2, m1Img, l1Img, dispatched } = setupEnhancerDoc();
    let loadCalls = 0;
    let cssCalls = 0;
    const opened: Array<{ items: unknown[]; index: number }> = [];

    enhanceProse({
      loadLightboxCss: async () => {
        cssCalls += 1;
      },
      loadLightbox: async () => {
        loadCalls += 1;
        return {
          collectLightboxGallery: () => ({ items: [], index: 0 }),
          openLightbox: (items, index = 0) => {
            opened.push({ items: [...items], index });
          },
        };
      },
    });

    expect(loadCalls).toBe(0);
    expect(cssCalls).toBe(0);
    img2.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(loadCalls).toBe(1);
    expect(cssCalls).toBe(1);
    expect(dispatched[0]?.type).toBe("rin:lightbox:open");
    expect(opened[0]?.items).toHaveLength(2);
    expect(opened[0]?.index).toBe(1);

    // Grouped via generic data-rin-lightbox-group attribute
    m1Img.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(opened[1]?.items).toHaveLength(2);
    expect(opened[1]?.index).toBe(0);

    // Theme-specific classes are NOT hardcoded as lightbox groups
    l1Img.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(opened[2]?.items).toHaveLength(1);
    expect(opened[2]?.index).toBe(0);
  });

  test("lets themes override via cancelable rin:lightbox:open or data-rin-custom-lightbox", async () => {
    const cancelled = setupEnhancerDoc({ cancelEvent: true });
    let loads = 0;
    enhanceProse({
      loadLightbox: async () => {
        loads += 1;
        return { collectLightboxGallery: () => ({ items: [], index: 0 }), openLightbox: () => {} };
      },
    });
    cancelled.img1.click();
    await Promise.resolve();
    expect(cancelled.dispatched).toHaveLength(1);
    expect(loads).toBe(0);

    const optedOut = setupEnhancerDoc({ customAttr: true });
    enhanceProse({
      loadLightbox: async () => {
        loads += 1;
        return { collectLightboxGallery: () => ({ items: [], index: 0 }), openLightbox: () => {} };
      },
    });
    optedOut.img1.click();
    await Promise.resolve();
    expect(optedOut.dispatched).toHaveLength(0);
    expect(loads).toBe(0);
  });

  test("passes previewSrc when data-rin-original-src differs from displayed src", async () => {
    const { img1, img2 } = setupEnhancerDoc();
    img1.src = "https://img.example/thumb.webp";
    img1.dataset.rinOriginalSrc = "https://img.example/full.webp";

    const opened: Array<{
      items: Array<{ src: string; previewSrc?: string; sourceEl?: unknown }>;
      index: number;
    }> = [];

    enhanceProse({
      loadLightbox: async () => ({
        collectLightboxGallery: () => ({ items: [], index: 0 }),
        openLightbox: (items, index = 0) => {
          opened.push({ items: [...items], index });
        },
      }),
    });

    img1.click();
    await Promise.resolve();
    expect(opened[0]?.items[0]?.src).toBe("https://img.example/full.webp");
    expect(opened[0]?.items[0]?.previewSrc).toBe("https://img.example/thumb.webp");
    expect(opened[0]?.items[0]?.sourceEl).toBe(img1);
    expect(opened[0]?.items[1]?.src).toBe("https://img.example/2.webp");
    expect(opened[0]?.items[1]?.previewSrc).toBeUndefined();
    expect(opened[0]?.items[1]?.sourceEl).toBe(img2);

    img2.click();
    await Promise.resolve();
    expect(opened[1]?.index).toBe(1);
  });
});
