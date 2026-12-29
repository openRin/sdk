import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { collectLightboxGallery, openLightbox } from "../dom/lightbox.ts";
import { computeFlipTransform } from "../dom/lightbox-hero.ts";
import {
  applyRubberBand,
  clampPan,
  clampScale,
  computeActualSizeScale,
  computePanBounds,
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
  isConnected = true;
  naturalWidth = 0;
  naturalHeight = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  clientWidth = 0;
  clientHeight = 0;
  src = "";
  alt = "";
  title = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private rect = { left: 0, top: 0, width: 800, height: 600 };
  classList = {
    add: (cls: string) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      set.add(cls);
      this.className = [...set].join(" ");
    },
    remove: (cls: string) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      set.delete(cls);
      this.className = [...set].join(" ");
    },
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
  };

  constructor(tag: string) {
    super();
    this.tagName = tag.toLowerCase();
  }
  setRect(next: { left: number; top: number; width: number; height: number }) {
    this.rect = next;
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
    return this.rect;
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

function setupDom(options: { lang?: string; reducedMotion?: boolean; manualRaf?: boolean } = {}) {
  const { lang = "zh-CN", reducedMotion = false, manualRaf = false } = options;
  const body = new FakeEl("body");
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const rafQueue: FrameRequestCallback[] = [];
  Object.defineProperty(globalThis, "Node", { value: FakeNode, configurable: true });
  const createdImages: FakeEl[] = [];
  Object.defineProperty(globalThis, "Image", {
    value: class extends FakeEl {
      constructor() {
        super("img");
        createdImages.push(this);
      }
    },
    configurable: true,
  });
  globalThis.requestAnimationFrame = (cb) => {
    if (manualRaf) {
      rafQueue.push(cb);
      return rafQueue.length;
    }
    cb(0);
    return 0;
  };
  const docObj: Record<string, unknown> = {
    documentElement: { lang },
    body,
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
  };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: docObj,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      innerWidth: 1024,
      innerHeight: 768,
      matchMedia: (query: string) => ({
        matches: reducedMotion && query.includes("prefers-reduced-motion"),
      }),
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
  return {
    body,
    winListeners,
    docListeners,
    createdImages,
    flushRaf: () => {
      while (rafQueue.length > 0) rafQueue.shift()!(0);
    },
  };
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

  test("computes pan bounds with rotation swap, clamps pan, and applies asymptotic rubber-band", () => {
    // 800x600 image at 2x in 1000x800 stage -> 1600x1200 -> overflow (300, 200)
    expect(computePanBounds(800, 600, 1000, 800, 2, 0)).toEqual({
      minX: -300,
      maxX: 300,
      minY: -200,
      maxY: 200,
    });
    // Rotated 90deg -> effective 1200x1600 -> overflow (100, 400)
    expect(computePanBounds(800, 600, 1000, 800, 2, 90)).toEqual({
      minX: -100,
      maxX: 100,
      minY: -400,
      maxY: 400,
    });
    // Fitting image has zero pan range
    expect(computePanBounds(400, 300, 1000, 800, 1, 0)).toEqual({
      minX: -0,
      maxX: 0,
      minY: -0,
      maxY: 0,
    });
    expect(clampPan(450, -320, { minX: -300, maxX: 300, minY: -200, maxY: 200 })).toEqual({
      tx: 300,
      ty: -200,
    });

    // Rubber band is identity inside range, damped outside, capped asymptotically below maxOvershoot.
    expect(applyRubberBand(50, -100, 100)).toBe(50);
    const smallOver = applyRubberBand(120, -100, 100, 0.32, 96);
    expect(smallOver).toBeGreaterThan(100);
    expect(smallOver).toBeLessThan(120);
    const hugeOver = applyRubberBand(10_000, -100, 100, 0.32, 96);
    expect(hugeOver).toBeGreaterThan(195);
    expect(hugeOver).toBeLessThanOrEqual(196);
    const negOver = applyRubberBand(-10_000, -100, 100, 0.32, 96);
    expect(negOver).toBeLessThan(-195);
    expect(negOver).toBeGreaterThanOrEqual(-196);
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

  test("computes FLIP transform delta between source and target rects", () => {
    const flip = computeFlipTransform(
      { left: 100, top: 100, width: 200, height: 100 },
      { left: 200, top: 200, width: 400, height: 200 },
    );
    expect(flip).toBe("translate3d(-200.00px, -150.00px, 0) scale(0.5000)");
    expect(
      computeFlipTransform(
        { left: 0, top: 0, width: 0, height: 100 },
        { left: 0, top: 0, width: 400, height: 200 },
      ),
    ).toBeNull();
  });
});

describe("openLightbox DOM behavior", () => {
  test("mounts controls without fullscreen button or f keybinding, handles nav/rotate/error", () => {
    const { body, winListeners, docListeners } = setupDom({ lang: "zh-CN", reducedMotion: true });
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
    expect(dialog.querySelectorAll("rin-lightbox-nav")).toHaveLength(2);

    // Toolbar has 6 buttons (zoom out, %, zoom in, 1:1, rotate left, rotate right) and 1 divider.
    const toolbar = dialog.querySelectorAll("rin-lightbox-toolbar")[0]!;
    expect(toolbar.querySelectorAll("rin-lightbox-btn")).toHaveLength(6);
    expect(toolbar.querySelectorAll("rin-lightbox-divider")).toHaveLength(1);
    expect(docListeners.get("fullscreenchange") ?? []).toHaveLength(0);
    expect(docListeners.get("webkitfullscreenchange") ?? []).toHaveLength(0);

    const stage = dialog.querySelectorAll("rin-lightbox-stage")[0]!;
    const img = dialog.querySelectorAll("rin-lightbox-img")[0]!;
    img.onerror?.();
    expect(stage.dataset.state).toBe("error");

    const keydown = winListeners.get("keydown")![0]!;
    let fPrevented = false;
    keydown({
      key: "f",
      preventDefault: () => {
        fPrevented = true;
      },
    });
    keydown({
      key: "F",
      preventDefault: () => {
        fPrevented = true;
      },
    });
    expect(fPrevented).toBe(false);

    keydown({ key: "ArrowRight", preventDefault: () => {} });
    expect(handle.getIndex()).toBe(1);
    expect(dialog.querySelectorAll("rin-lightbox-counter")[0]!.textContent).toBe("2 / 2");
    expect(stage.dataset.state).toBe("loading");

    keydown({ key: "r", preventDefault: () => {} });
    expect(img.style.transform).toContain("rotate(90deg)");

    handle.close();
    expect(winListeners.get("keydown")).toHaveLength(0);
  });

  test("sizes SVG items with contrast canvas, stores sourceEl, and clears SVG mode on raster slides", () => {
    const { body } = setupDom({ lang: "en", reducedMotion: true });
    const trigger = Object.assign(new FakeEl("img"), {
      src: "https://img.example/logo.svg?v=1",
      alt: "Logo SVG",
    });
    trigger.setRect({ left: 0, top: 0, width: 200, height: 100 });
    const collected = collectLightboxGallery(trigger as unknown as HTMLImageElement);
    expect(collected.items[0]?.isSvg).toBe(true);
    expect(collected.items[0]?.aspectRatio).toBe(2);
    expect(collected.items[0]?.sourceEl).toBe(trigger as unknown as HTMLImageElement);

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

  test("clicking the image never closes the lightbox while clicking the backdrop stage does", () => {
    const { body } = setupDom({ lang: "en", reducedMotion: true });
    const handle = openLightbox([{ src: "https://img.example/pic.webp", alt: "Pic" }]);
    const dialog = body.children[0] as FakeEl;
    const stage = dialog.querySelectorAll("rin-lightbox-stage")[0]!;
    const img = dialog.querySelectorAll("rin-lightbox-img")[0]!;

    stage.dispatchEvent({
      type: "pointerdown",
      target: img,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    stage.dispatchEvent({
      type: "pointerup",
      target: img,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    stage.dispatchEvent({ type: "click", target: img });
    expect(dialog.open).toBe(true);

    stage.dispatchEvent({
      type: "pointerdown",
      target: img,
      pointerId: 2,
      clientX: 120,
      clientY: 120,
    });
    stage.dispatchEvent({
      type: "pointerup",
      target: img,
      pointerId: 2,
      clientX: 120,
      clientY: 120,
    });
    stage.dispatchEvent({ type: "click", target: stage });
    expect(dialog.open).toBe(true);

    stage.dispatchEvent({
      type: "pointerdown",
      target: stage,
      pointerId: 3,
      clientX: 10,
      clientY: 10,
    });
    stage.dispatchEvent({
      type: "pointerup",
      target: stage,
      pointerId: 3,
      clientX: 10,
      clientY: 10,
    });
    stage.dispatchEvent({ type: "click", target: stage });
    expect(dialog.open).toBe(false);
    handle.close();
  });

  test("runs Hero FLIP open/close transition and handles Escape cancel event", () => {
    const { body, flushRaf } = setupDom({ lang: "en", manualRaf: true });
    const sourceEl = new FakeEl("img");
    sourceEl.setRect({ left: 100, top: 80, width: 200, height: 150 });

    const onCloseCalls: number[] = [];
    const handle = openLightbox(
      [
        {
          src: "https://img.example/hero.webp",
          alt: "Hero",
          sourceEl: sourceEl as unknown as HTMLImageElement,
        },
      ],
      0,
      { onClose: () => onCloseCalls.push(1) },
    );

    const dialog = body.children[0] as FakeEl;
    const stage = dialog.querySelectorAll("rin-lightbox-stage")[0]!;
    const img = dialog.querySelectorAll("rin-lightbox-img")[0]!;
    // Before rAF: img starts at FLIP delta with no transition.
    expect(img.style.transition).toBe("none");
    expect(img.style.transform).toContain("scale(0.2500)");
    expect(dialog.dataset.open).toBeUndefined();

    flushRaf();
    expect(dialog.dataset.open).toBe("true");
    expect(img.style.transform).toBe("translate3d(0px, 0px, 0) scale(1) rotate(0deg)");
    expect(img.style.transition).toContain("260ms");
    img.dispatchEvent({ type: "transitionend", propertyName: "transform" });
    expect(img.style.transition).toBe("");

    img.onload?.();
    expect(stage.dataset.state).toBe("ready");

    // Native Escape cancel event is prevented to play Hero close FLIP first.
    let cancelPrevented = false;
    dialog.dispatchEvent({
      type: "cancel",
      preventDefault: () => {
        cancelPrevented = true;
      },
    });
    expect(cancelPrevented).toBe(true);
    expect(dialog.open).toBe(true);
    expect(dialog.dataset.closing).toBe("true");
    expect(dialog.dataset.closingMode).toBe("hero");
    expect(dialog.dataset.open).toBeUndefined();
    expect(img.style.transition).toContain("220ms");
    expect(img.style.transform).toContain("scale(0.2500)");

    // Repeated close calls are ignored while closing.
    handle.close();
    img.dispatchEvent({ type: "transitionend", propertyName: "transform" });
    expect(dialog.open).toBe(false);
    expect(onCloseCalls).toHaveLength(1);
  });

  test("Hero close safety fallback closes dialog even when transitionend never fires", async () => {
    const { body } = setupDom({ lang: "en" });
    const sourceEl = new FakeEl("img");
    sourceEl.setRect({ left: 50, top: 50, width: 160, height: 120 });

    const handle = openLightbox([
      {
        src: "https://img.example/hero-fallback.webp",
        alt: "Fallback",
        sourceEl: sourceEl as unknown as HTMLImageElement,
      },
    ]);
    const dialog = body.children[0] as FakeEl;
    const img = dialog.querySelectorAll("rin-lightbox-img")[0]!;
    img.onload?.();

    handle.close();
    expect(dialog.open).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(dialog.open).toBe(false);
  });

  test("applies rubber-band resistance during drag and smoothly bounces back inside bounds", () => {
    const { body, winListeners } = setupDom({ lang: "en" });
    const handle = openLightbox([{ src: "https://img.example/pan.webp", alt: "Pan" }]);
    const dialog = body.children[0] as FakeEl;
    const stage = dialog.querySelectorAll("rin-lightbox-stage")[0]!;
    const img = dialog.querySelectorAll("rin-lightbox-img")[0]!;

    stage.setRect({ left: 0, top: 0, width: 1000, height: 800 });
    img.offsetWidth = 800;
    img.offsetHeight = 600;
    img.setRect({ left: 100, top: 100, width: 800, height: 600 });
    img.onload?.();

    // Zoom in to 1.5625x (2x stepZoom: 1 -> 1.25 -> 1.5625 -> 1.953125 -> 2.4414)
    const keydown = winListeners.get("keydown")![0]!;
    keydown({ key: "+", preventDefault: () => {} });
    keydown({ key: "+", preventDefault: () => {} });
    keydown({ key: "+", preventDefault: () => {} });
    keydown({ key: "+", preventDefault: () => {} });
    // Now scale is ~2.44 -> effW ~1953, stageW 1000 -> maxX ~476.56
    stage.dispatchEvent({
      type: "pointerdown",
      target: img,
      pointerId: 1,
      clientX: 500,
      clientY: 400,
    });
    stage.dispatchEvent({
      type: "pointermove",
      target: img,
      pointerId: 1,
      clientX: 1500, // +1000px drag, well past maxX ~476
      clientY: 400,
    });
    expect(img.classList.contains("is-animating")).toBe(false);
    const matchMove = /translate3d\(([-0-9.]+)px/.exec(img.style.transform ?? "");
    const moveTx = Number(matchMove?.[1] ?? "0");
    // Rubber-banded: past 476 but strictly less than raw 1000 and bounded by 476 + 96.
    expect(moveTx).toBeGreaterThan(476);
    expect(moveTx).toBeLessThan(573);

    // Release bounces smoothly back inside maxX with .is-animating.
    stage.dispatchEvent({
      type: "pointerup",
      target: img,
      pointerId: 1,
      clientX: 1500,
      clientY: 400,
    });
    expect(img.classList.contains("is-animating")).toBe(true);
    const matchUp = /translate3d\(([-0-9.]+)px/.exec(img.style.transform ?? "");
    const upTx = Number(matchUp?.[1] ?? "0");
    expect(upTx).toBeCloseTo(476.56, 1);

    img.dispatchEvent({ type: "transitionend", propertyName: "transform" });
    expect(img.classList.contains("is-animating")).toBe(false);

    // Zooming out clamps back inside new tighter bounds with bounce animation.
    keydown({ key: "-", preventDefault: () => {} });
    expect(img.classList.contains("is-animating")).toBe(true);
    const matchZoomOut = /translate3d\(([-0-9.]+)px/.exec(img.style.transform ?? "");
    expect(Number(matchZoomOut?.[1] ?? "0")).toBeLessThan(upTx);

    // Fade-only close completes on opacity transitionend with no dangling timer.
    handle.close();
    expect(dialog.dataset.closing).toBe("true");
    expect(dialog.dataset.closingMode).toBeUndefined();
    dialog.dispatchEvent({ type: "transitionend", propertyName: "opacity" });
    expect(dialog.open).toBe(false);
  });

  test("lightbox.less never pairs --rin-motion-fast with an extra timing function", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/lightbox.less"), "utf8");
    expect(css).not.toMatch(/var\(--rin-motion-fast[^;]*\)\s+(?:ease|linear|cubic-bezier)/);
    expect(css).toContain('data-closing-mode="hero"');
  });

  test("shows previewSrc immediately and swaps to original src in-place after background preload", () => {
    const { body, winListeners, createdImages } = setupDom({ lang: "en", reducedMotion: true });
    const trigger = Object.assign(new FakeEl("img"), {
      src: "https://img.example/thumb.webp",
      currentSrc: "https://img.example/thumb.webp",
      dataset: { rinOriginalSrc: "https://img.example/original.webp" },
      alt: "Progressive",
    }) as unknown as HTMLImageElement;
    const sameTrigger = Object.assign(new FakeEl("img"), {
      src: "https://img.example/same.webp",
      currentSrc: "https://img.example/same.webp",
      dataset: { rinOriginalSrc: "https://img.example/same.webp" },
      alt: "Same",
    }) as unknown as HTMLImageElement;

    const collected = collectLightboxGallery(trigger);
    expect(collected.items[0]?.src).toBe("https://img.example/original.webp");
    expect(collected.items[0]?.previewSrc).toBe("https://img.example/thumb.webp");
    expect(collectLightboxGallery(sameTrigger).items[0]?.previewSrc).toBeUndefined();

    const handle = openLightbox([
      collected.items[0]!,
      {
        src: "https://img.example/second-hd.webp",
        previewSrc: "https://img.example/second-sm.webp",
      },
    ]);
    const dialog = body.children[0] as FakeEl;
    const stage = dialog.querySelectorAll("rin-lightbox-stage")[0]!;
    const img = createdImages[0]!;
    const loader = createdImages[1]!;

    expect(img.src).toBe("https://img.example/thumb.webp");
    expect(loader.src).toBe("https://img.example/original.webp");
    img.onload?.();
    expect(stage.dataset.state).toBe("ready");

    const keydown = winListeners.get("keydown")![0]!;
    keydown({ key: "r", preventDefault: () => {} });
    expect(img.style.transform).toContain("rotate(90deg)");

    loader.onload?.();
    expect(img.src).toBe("https://img.example/original.webp");
    expect(stage.dataset.state).toBe("ready");
    expect(img.style.transform).toContain("rotate(90deg)");

    handle.goTo(1);
    const loader2 = createdImages[2]!;
    expect(img.src).toBe("https://img.example/second-sm.webp");
    expect(loader2.src).toBe("https://img.example/second-hd.webp");
    img.onload?.();
    expect(stage.dataset.state).toBe("ready");
    loader2.onerror?.();
    expect(img.src).toBe("https://img.example/second-sm.webp");
    expect(stage.dataset.state).toBe("ready");

    handle.goTo(0);
    const staleLoader = createdImages[3]!;
    handle.goTo(1);
    staleLoader.onload?.();
    expect(img.src).toBe("https://img.example/second-sm.webp");

    handle.close();
  });

  test("marks lightbox image as blurhash-disabled and blurhash.less excludes .rin-lightbox-img", () => {
    const { body, createdImages } = setupDom({ lang: "en", reducedMotion: true });
    const handle = openLightbox([
      {
        src: "/blob/uploads/photo.jpg#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj&width=1280&height=1707",
        previewSrc:
          "/blob/_variants/uploads/photo.jpg/md.webp#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj&width=1280&height=1707",
        alt: "Photo",
      },
    ]);

    const img = createdImages[0]!;
    expect(img.className).toBe("rin-lightbox-img");
    expect(img.dataset.rinBlurhashDisabled).toBe("1");

    const blurhashCss = readFileSync(
      resolve(import.meta.dir, "../styles/blurhash.less"),
      "utf8",
    ).replace(/\s+/g, "");
    expect(blurhashCss).toContain(
      'img[data-rin-blurhash]:not([data-rin-blurhash="1"]):not([data-rin-blurhash-loaded="1"]):not([data-rin-blurhash-disabled="1"]):not(.rin-lightbox-img)',
    );
    expect(blurhashCss).toContain(
      'img[src*="#blurhash="]:not([data-rin-blurhash-loaded="1"]):not([data-rin-blurhash-disabled="1"]):not(.rin-lightbox-img)',
    );
    expect(blurhashCss).toContain(
      'img[data-rin-blurhash-hydrated="1"]:not([data-rin-blurhash-loaded="1"]):not([data-rin-blurhash-disabled="1"]):not(.rin-lightbox-img)',
    );

    const dialog = body.children[0] as FakeEl;
    expect(dialog.dataset.open).toBe("true");
    handle.close();
  });
});
