import { afterEach, describe, expect, test } from "bun:test";
import { collectLightboxGallery, openLightbox } from "../dom/lightbox.ts";
import {
  clampScale,
  computeActualSizeScale,
  computeSvgDisplaySize,
  isSvgImageUrl,
  LIGHTBOX_MAX_SCALE,
  LIGHTBOX_MIN_SCALE,
  normalizeRotation,
  resolveLightboxLabels,
  stepZoom,
  zoomAroundPoint,
} from "../dom/lightbox-transform.ts";

class FakeNode {}

class FakeEl extends FakeNode {
  tagName: string;
  className = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: Array<FakeEl | string> = [];
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  open = false;
  hidden = false;
  draggable = true;
  complete = false;
  naturalWidth = 0;
  naturalHeight = 0;
  src = "";
  alt = "";
  title = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  classList = {
    add: (cls: string) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      set.add(cls);
      this.className = [...set].join(" ");
    },
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
  };

  constructor(tag: string) {
    super();
    this.tagName = tag.toLowerCase();
  }
  setAttribute(k: string, v: string) {
    this.attributes.set(k, v);
    if (k === "class") this.className = v;
    if (k === "title") this.title = v;
  }
  getAttribute(k: string) {
    return this.attributes.get(k) ?? null;
  }
  addEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i !== -1) arr.splice(i, 1);
  }
  dispatchEvent(ev: { type: string; [k: string]: unknown }) {
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
  }
  append(...nodes: Array<FakeEl | string>) {
    for (const n of nodes) if (n !== "") this.children.push(n);
  }
  appendChild(node: FakeEl) {
    this.children.push(node);
    return node;
  }
  replaceChildren(...nodes: Array<FakeEl | string>) {
    this.children = [...nodes];
  }
  get textContent() {
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  set textContent(v: string) {
    this.children = v ? [v] : [];
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.dispatchEvent({ type: "close" });
  }
  remove() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 800, height: 600 };
  }
  querySelectorAll(cls: string): FakeEl[] {
    const out: FakeEl[] = [];
    for (const c of this.children) {
      if (c instanceof FakeEl) {
        if (c.classList.contains(cls)) out.push(c);
        out.push(...c.querySelectorAll(cls));
      }
    }
    return out;
  }
}

const orig = {
  document: globalThis.document,
  window: globalThis.window,
  Node: globalThis.Node,
  Image: globalThis.Image,
  raf: globalThis.requestAnimationFrame,
};

function restoreGlobal(key: "document" | "window" | "Node" | "Image", value: unknown) {
  if (value === undefined) {
    delete (globalThis as Record<string, unknown>)[key];
  } else {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
}

afterEach(() => {
  restoreGlobal("document", orig.document);
  restoreGlobal("window", orig.window);
  restoreGlobal("Node", orig.Node);
  restoreGlobal("Image", orig.Image);
  if (orig.raf === undefined) delete (globalThis as Record<string, unknown>).requestAnimationFrame;
  else globalThis.requestAnimationFrame = orig.raf;
});

function setupDom(lang = "zh-CN") {
  const body = new FakeEl("body");
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  Object.defineProperty(globalThis, "Node", { value: FakeNode, configurable: true });
  Object.defineProperty(globalThis, "Image", {
    value: class extends FakeEl {
      constructor() {
        super("img");
      }
    },
    configurable: true,
  });
  globalThis.requestAnimationFrame = (cb) => {
    cb(0);
    return 0;
  };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      documentElement: { lang },
      body,
      fullscreenElement: null,
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      addEventListener: (t: string, fn: (ev: unknown) => void) => {
        const arr = docListeners.get(t) ?? [];
        arr.push(fn);
        docListeners.set(t, arr);
      },
      removeEventListener: (t: string, fn: (ev: unknown) => void) => {
        const arr = docListeners.get(t);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i !== -1) arr.splice(i, 1);
      },
    },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: (t: string, fn: (ev: unknown) => void) => {
        const arr = winListeners.get(t) ?? [];
        arr.push(fn);
        winListeners.set(t, arr);
      },
      removeEventListener: (t: string, fn: (ev: unknown) => void) => {
        const arr = winListeners.get(t);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i !== -1) arr.splice(i, 1);
      },
    },
  });
  return { body, winListeners };
}

describe("lightbox transform helpers", () => {
  test("clamps zoom scale, steps cleanly, and zooms around cursor point", () => {
    expect(clampScale(0.01)).toBe(LIGHTBOX_MIN_SCALE);
    expect(clampScale(99)).toBe(LIGHTBOX_MAX_SCALE);
    expect(stepZoom(1, "in")).toBeCloseTo(1.25);
    expect(stepZoom(1, "out")).toBeCloseTo(0.8);
    expect(normalizeRotation(-90)).toBe(270);
    expect(computeActualSizeScale(1600, 1200, 800, 600)).toBe(2);

    const zoomed = zoomAroundPoint({ scale: 1, tx: 0, ty: 0, rotation: 0 }, 2, 100, -50);
    expect(zoomed.scale).toBe(2);
    expect(zoomed.tx).toBe(-100);
    expect(zoomed.ty).toBe(50);
  });

  test("resolves 4-locale labels and applies overrides", () => {
    expect(resolveLightboxLabels("zh-CN").close).toContain("关闭");
    expect(resolveLightboxLabels("zh-TW").close).toContain("關閉");
    expect(resolveLightboxLabels("ja").close).toContain("閉じる");
    expect(resolveLightboxLabels("en", { close: "Dismiss" }).close).toBe("Dismiss");
  });

  test("detects SVG URLs and computes bounded aspect-preserving display size", () => {
    expect(isSvgImageUrl("https://cdn.example/logo.svg")).toBe(true);
    expect(isSvgImageUrl("https://cdn.example/logo.SVG?v=2#view")).toBe(true);
    expect(isSvgImageUrl("data:image/svg+xml;utf8,<svg/>")).toBe(true);
    expect(isSvgImageUrl("https://cdn.example/photo.png?format=svg")).toBe(false);
    expect(isSvgImageUrl("")).toBe(false);

    expect(computeSvgDisplaySize(1000, 800, 1)).toEqual({ width: 624, height: 624 });
    expect(computeSvgDisplaySize(1000, 800, 4)).toEqual({ width: 780, height: 195 });
    expect(computeSvgDisplaySize(1000, 800, 1 / 3)).toEqual({ width: 208, height: 624 });
  });
});

describe("openLightbox DOM behavior", () => {
  test("mounts viewport top-right close button, prev/next nav, toolbar controls, error fallback, and keyboard nav", () => {
    const { body, winListeners } = setupDom("zh-CN");
    const handle = openLightbox(
      [
        { src: "https://img.example/1.webp", alt: "First" },
        { src: "https://img.example/2.webp", alt: "Second" },
      ],
      0,
    );

    const dialog = body.children[0] as FakeEl;
    expect(dialog.className).toBe("rin-lightbox-dialog");
    expect(dialog.dataset.open).toBe("true");
    const topbar = dialog.querySelectorAll("rin-lightbox-topbar")[0]!;
    expect(topbar.querySelectorAll("rin-lightbox-close")).toHaveLength(1);
    expect(dialog.querySelectorAll("rin-lightbox-counter")[0]!.textContent).toBe("1 / 2");
    expect(dialog.querySelectorAll("rin-lightbox-toolbar")).toHaveLength(1);
    expect(dialog.querySelectorAll("rin-lightbox-nav")).toHaveLength(2);

    const stage = dialog.querySelectorAll("rin-lightbox-stage")[0]!;
    const img = dialog.querySelectorAll("rin-lightbox-img")[0]!;
    img.onerror?.();
    expect(stage.dataset.state).toBe("error");

    const keydown = winListeners.get("keydown")![0]!;
    keydown({ key: "ArrowRight", preventDefault: () => {} });
    expect(handle.getIndex()).toBe(1);
    expect(dialog.querySelectorAll("rin-lightbox-counter")[0]!.textContent).toBe("2 / 2");
    expect(stage.dataset.state).toBe("loading");

    keydown({ key: "r", preventDefault: () => {} });
    expect(img.style.transform).toContain("rotate(90deg)");

    handle.close();
    expect(winListeners.get("keydown")).toHaveLength(0);
  });

  test("sizes SVG items with contrast canvas and clears SVG mode on raster slides", () => {
    const { body } = setupDom("en");
    const trigger = Object.assign(new FakeEl("img"), {
      src: "https://img.example/logo.svg?v=1",
      alt: "Logo SVG",
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
    }) as unknown as HTMLImageElement;
    const collected = collectLightboxGallery(trigger);
    expect(collected.items[0]?.isSvg).toBe(true);
    expect(collected.items[0]?.aspectRatio).toBe(2);

    const handle = openLightbox([
      collected.items[0]!,
      { src: "https://img.example/blob/no-ext-svg", alt: "Extensionless SVG" },
      { src: "https://img.example/photo.png", alt: "Photo" },
    ]);
    const dialog = body.children[0] as FakeEl;
    const stage = dialog.querySelectorAll("rin-lightbox-stage")[0]!;
    const img = dialog.querySelectorAll("rin-lightbox-img")[0]!;

    expect(img.dataset.svg).toBe("true");
    expect(Number.parseInt(img.style.width ?? "0", 10)).toBeGreaterThan(0);
    expect(Number.parseInt(img.style.height ?? "0", 10)).toBeGreaterThan(0);
    expect(Number.parseInt(img.style.width ?? "0", 10)).toBeGreaterThan(
      Number.parseInt(img.style.height ?? "0", 10),
    );
    img.onload?.();
    expect(stage.dataset.state).toBe("ready");

    handle.goTo(1);
    expect(img.dataset.svg).toBeUndefined();
    img.naturalWidth = 0;
    img.naturalHeight = 0;
    img.onload?.();
    expect(img.dataset.svg).toBe("true");
    expect(Number.parseInt(img.style.width ?? "0", 10)).toBeGreaterThan(0);
    expect(stage.dataset.state).toBe("ready");

    handle.goTo(2);
    expect(img.dataset.svg).toBeUndefined();
    expect(img.style.width).toBe("");
    expect(img.style.height).toBe("");
    handle.close();
  });
});
