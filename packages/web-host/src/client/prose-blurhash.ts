import {
  type BlurHashMeta,
  decodeBlurHash,
  isValidBlurHash,
  parseBlurHashFragment,
} from "@openrin/ui/blurhash";
import { applyImageFragmentDimensionsToElement } from "./image-fragment-dimensions.ts";

export const BLURHASH_IMAGE_SELECTOR = 'img[data-rin-blurhash], img[src*="#blurhash="]';

const DECODE_WIDTH = 32;
const MIN_DECODE_HEIGHT = 8;
const MAX_DECODE_HEIGHT = 32;
const DEFAULT_DECODE_HEIGHT = 24;
const FADE_OUT_MS = 260;

function computeDecodeSize(width?: number, height?: number): { w: number; h: number } {
  if (!width || !height || width <= 0 || height <= 0) {
    return { w: DECODE_WIDTH, h: DEFAULT_DECODE_HEIGHT };
  }
  const scaledH = Math.round((DECODE_WIDTH * height) / width);
  return {
    w: DECODE_WIDTH,
    h: Math.max(MIN_DECODE_HEIGHT, Math.min(MAX_DECODE_HEIGHT, scaledH)),
  };
}

function parseAttrPositiveInt(value: string | null): number | undefined {
  if (!value) return undefined;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

function resolveBlurHashMeta(img: HTMLImageElement): BlurHashMeta | null {
  const rawSrc = img.getAttribute("src") || img.src || "";
  const fragmentMeta = parseBlurHashFragment(rawSrc);
  const attrHash = img.dataset.rinBlurhash?.trim();
  const attrWidth = parseAttrPositiveInt(img.getAttribute("width"));
  const attrHeight = parseAttrPositiveInt(img.getAttribute("height"));

  if (attrHash && attrHash !== "1" && isValidBlurHash(attrHash)) {
    const width = fragmentMeta?.width ?? attrWidth;
    const height = fragmentMeta?.height ?? attrHeight;
    return {
      hash: attrHash,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    };
  }

  return fragmentMeta;
}

function createOverlayCanvas(meta: BlurHashMeta): HTMLCanvasElement | null {
  const { w, h } = computeDecodeSize(meta.width, meta.height);
  let pixels: Uint8ClampedArray;
  try {
    pixels = decodeBlurHash(meta.hash, w, h);
  } catch {
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const imageData = ctx.createImageData(w, h);
  imageData.data.set(pixels);
  ctx.putImageData(imageData, 0, 0);

  canvas.className = "rin-blurhash-canvas";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.position = "absolute";
  canvas.style.inset = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.pointerEvents = "none";
  canvas.style.transition = `opacity ${FADE_OUT_MS}ms ease`;
  canvas.style.opacity = "1";
  return canvas;
}

function ensurePositionedContainer(container: ParentNode): void {
  const el = container as HTMLElement;
  if (!el || !el.style) return;
  if (typeof getComputedStyle === "function") {
    try {
      if (getComputedStyle(el).position === "static") {
        el.style.position = "relative";
      }
      return;
    } catch {
      // Fallback for non-standard DOM environments.
    }
  }
  if (!el.style.position) {
    el.style.position = "relative";
  }
}

function hydrateCoverImage(img: HTMLImageElement, parent: ParentNode, meta: BlurHashMeta): void {
  const canvas = createOverlayCanvas(meta);
  if (!canvas) return;

  img.dataset.rinBlurhashHydrated = "1";
  canvas.style.objectFit = "cover";
  ensurePositionedContainer(parent);
  parent.insertBefore(canvas, (img.nextSibling as ChildNode | null) ?? null);

  let cleaned = false;
  const teardown = (immediate: boolean) => {
    if (cleaned) return;
    cleaned = true;
    img.removeEventListener("load", onLoad);
    img.removeEventListener("error", onError);
    if (immediate) {
      canvas.remove();
    } else {
      canvas.style.opacity = "0";
      setTimeout(() => {
        canvas.remove();
      }, FADE_OUT_MS + 40);
    }
  };

  const onLoad = () => teardown(false);
  const onError = () => teardown(true);

  img.addEventListener("load", onLoad, { once: true });
  img.addEventListener("error", onError, { once: true });

  if (img.complete) {
    teardown(img.naturalWidth === 0);
  }
}

function hydrateInlineImage(img: HTMLImageElement, parent: ParentNode, meta: BlurHashMeta): void {
  const canvas = createOverlayCanvas(meta);
  if (!canvas) return;

  img.dataset.rinBlurhashHydrated = "1";

  const prevAspectRatio = img.style.aspectRatio;
  const prevWidthStyle = img.style.width;
  let appliedTempAspectRatio = false;
  let appliedTempWidth = false;

  if (meta.width && meta.height) {
    if (!img.style.aspectRatio) {
      img.style.aspectRatio = `${meta.width} / ${meta.height}`;
      appliedTempAspectRatio = true;
    }
    if (!img.style.width && !img.getAttribute("width")) {
      img.style.width = `${meta.width}px`;
      appliedTempWidth = true;
    }
  }

  const wrapper = document.createElement("span");
  wrapper.className = "rin-blurhash-wrap";
  wrapper.style.position = "relative";
  wrapper.style.display = "inline-block";
  wrapper.style.maxWidth = "100%";
  wrapper.style.lineHeight = "0";
  wrapper.style.overflow = "hidden";
  wrapper.style.verticalAlign = "top";

  parent.insertBefore(wrapper, img);
  wrapper.appendChild(img);
  wrapper.appendChild(canvas);

  let cleaned = false;
  const teardown = (immediate: boolean) => {
    if (cleaned) return;
    cleaned = true;
    img.removeEventListener("load", onLoad);
    img.removeEventListener("error", onError);
    if (appliedTempWidth) {
      img.style.width = prevWidthStyle;
    }
    const finish = () => {
      if (appliedTempAspectRatio) {
        img.style.aspectRatio = prevAspectRatio ?? "";
      }
      canvas.remove();
      if (wrapper.parentNode && img.parentNode === wrapper) {
        wrapper.parentNode.insertBefore(img, wrapper);
        wrapper.remove();
      }
    };
    if (immediate) {
      finish();
    } else {
      canvas.style.opacity = "0";
      setTimeout(finish, FADE_OUT_MS + 40);
    }
  };

  const onLoad = () => teardown(false);
  const onError = () => teardown(true);

  img.addEventListener("load", onLoad, { once: true });
  img.addEventListener("error", onError, { once: true });

  if (img.complete) {
    teardown(img.naturalWidth === 0);
  }
}

function hydrateSingleImage(img: HTMLImageElement): void {
  applyImageFragmentDimensionsToElement(img);
  if (img.dataset.rinBlurhashDisabled === "1") return;
  if (img.dataset.rinBlurhashHydrated === "1" || img.dataset.rinBlurhash === "1") return;
  if (img.complete && img.naturalWidth > 0) {
    img.dataset.rinBlurhashHydrated = "1";
    return;
  }

  const meta = resolveBlurHashMeta(img);
  if (!meta) return;

  const parent = img.parentNode;
  if (!parent) return;

  if (img.dataset.rinBlurhashMode === "cover") {
    hydrateCoverImage(img, parent, meta);
  } else {
    hydrateInlineImage(img, parent, meta);
  }
}

export function hydrateBlurHashImages(images?: Iterable<HTMLImageElement>): void {
  if (typeof document === "undefined") return;
  const targets = images ?? document.querySelectorAll<HTMLImageElement>(BLURHASH_IMAGE_SELECTOR);
  for (const img of targets) {
    hydrateSingleImage(img);
  }
}
