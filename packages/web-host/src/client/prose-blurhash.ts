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

const lazyProgressTargets = new WeakMap<Element, () => void>();
const observedProgressTargets = new Set<HTMLImageElement>();
const detachedCleanupCallbacks = new WeakMap<HTMLImageElement, () => void>();
let sharedProgressObserver: IntersectionObserver | null = null;

function releaseProgressTarget(img: HTMLImageElement): void {
  lazyProgressTargets.delete(img);
  observedProgressTargets.delete(img);
  if (sharedProgressObserver) {
    sharedProgressObserver.unobserve(img);
    if (observedProgressTargets.size === 0) {
      sharedProgressObserver.disconnect();
      sharedProgressObserver = null;
    }
  }
}

export function pruneDisconnectedBlurHashTargets(): number {
  let pruned = 0;
  for (const img of [...observedProgressTargets]) {
    if (img.isConnected !== false) continue;
    pruned += 1;
    const cleanup = detachedCleanupCallbacks.get(img);
    detachedCleanupCallbacks.delete(img);
    releaseProgressTarget(img);
    cleanup?.();
  }
  return pruned;
}

function getProgressObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedProgressObserver) {
    sharedProgressObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const target = entry.target as HTMLImageElement;
          if (!entry.isIntersecting) {
            if (target.isConnected === false) {
              const cleanup = detachedCleanupCallbacks.get(target);
              detachedCleanupCallbacks.delete(target);
              releaseProgressTarget(target);
              cleanup?.();
            }
            continue;
          }
          const activate = lazyProgressTargets.get(target);
          if (activate) {
            releaseProgressTarget(target);
            activate();
          }
        }
        pruneDisconnectedBlurHashTargets();
      },
      { rootMargin: "200px 0px" },
    );
  }
  return sharedProgressObserver;
}

function unobserveProgressTarget(img: HTMLImageElement): void {
  if (!lazyProgressTargets.has(img) && !observedProgressTargets.has(img)) return;
  releaseProgressTarget(img);
}

function observeProgressActivation(img: HTMLImageElement, progress: HTMLElement): () => void {
  const activate = () => {
    progress.classList.add("is-loading");
  };
  const isLazy = img.loading === "lazy" || img.getAttribute("loading") === "lazy";
  if (!isLazy) {
    activate();
    return () => {};
  }
  pruneDisconnectedBlurHashTargets();
  const observer = getProgressObserver();
  if (!observer) {
    activate();
    return () => {};
  }
  lazyProgressTargets.set(img, activate);
  observedProgressTargets.add(img);
  observer.observe(img);
  return () => unobserveProgressTarget(img);
}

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

function readComputedBorderRadius(img: HTMLImageElement): string {
  if (typeof getComputedStyle !== "function") return "";
  try {
    const radius = getComputedStyle(img).borderRadius?.trim() ?? "";
    return radius && radius !== "0px" ? radius : "";
  } catch {
    return "";
  }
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
  canvas.style.zIndex = "2";
  canvas.style.pointerEvents = "none";
  canvas.style.transition = `opacity ${FADE_OUT_MS}ms ease`;
  canvas.style.opacity = "1";
  return canvas;
}

function createProgressBar(): HTMLElement {
  const track = document.createElement("span");
  track.className = "rin-blurhash-progress";
  track.setAttribute("aria-hidden", "true");
  const bar = document.createElement("span");
  bar.className = "rin-blurhash-progress-bar";
  track.appendChild(bar);
  return track;
}

function ensurePositionedContainer(container: ParentNode): void {
  const el = container as HTMLElement;
  if (!el?.style) return;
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

function isRetryableFallbackError(img: HTMLImageElement): boolean {
  return Boolean(img.dataset.rinOriginalSrc && img.dataset.rinFellBack !== "1");
}

function bindDecodeReveal(params: {
  img: HTMLImageElement;
  canvas: HTMLCanvasElement;
  progress: HTMLElement;
  prevOpacity: string;
  stopObserving: () => void;
  onCleanup: (immediate: boolean) => void;
}): void {
  const { img, canvas, progress, prevOpacity, stopObserving, onCleanup } = params;
  let cleaned = false;
  let decoding = false;

  const finalize = (immediate: boolean) => {
    if (cleaned) return;
    cleaned = true;
    detachedCleanupCallbacks.delete(img);
    stopObserving();
    img.removeEventListener("load", onLoad);
    img.removeEventListener("error", onError);
    img.dataset.rinBlurhashLoaded = "1";
    img.style.opacity = prevOpacity;

    if (immediate) {
      progress.remove();
      onCleanup(true);
      return;
    }

    progress.classList.remove("is-loading");
    progress.classList.add("is-complete");
    progress.classList.add("is-fading");
    progress.style.opacity = "0";
    canvas.style.opacity = "0";
    setTimeout(() => {
      progress.remove();
      onCleanup(false);
    }, FADE_OUT_MS + 40);
  };

  const revealAfterDecode = () => {
    if (cleaned || decoding) return;
    if (typeof img.decode === "function") {
      decoding = true;
      void img.decode().then(
        () => {
          finalize(false);
        },
        () => {
          finalize(img.naturalWidth === 0);
        },
      );
      return;
    }
    finalize(false);
  };

  const onLoad = () => {
    revealAfterDecode();
  };

  const onError = () => {
    if (isRetryableFallbackError(img)) {
      return;
    }
    finalize(true);
  };

  img.addEventListener("load", onLoad);
  img.addEventListener("error", onError);
  detachedCleanupCallbacks.set(img, () => finalize(true));

  if (img.complete) {
    if (img.naturalWidth > 0) {
      revealAfterDecode();
    } else if (!isRetryableFallbackError(img)) {
      finalize(true);
    }
  }
}

function hydrateCoverImage(img: HTMLImageElement, parent: ParentNode, meta: BlurHashMeta): void {
  const canvas = createOverlayCanvas(meta);
  if (!canvas) return;

  const prevOpacity = img.style.opacity ?? "";
  img.dataset.rinBlurhashHydrated = "1";
  img.style.opacity = "0";
  canvas.style.objectFit = "cover";
  const radius = readComputedBorderRadius(img);
  if (radius) {
    canvas.style.borderRadius = radius;
  }

  const progress = createProgressBar();
  ensurePositionedContainer(parent);
  const afterImg = (img.nextSibling as ChildNode | null) ?? null;
  parent.insertBefore(canvas, afterImg);
  parent.insertBefore(progress, (canvas.nextSibling as ChildNode | null) ?? null);
  const stopObserving = observeProgressActivation(img, progress);

  bindDecodeReveal({
    img,
    canvas,
    progress,
    prevOpacity,
    stopObserving,
    onCleanup: () => {
      canvas.remove();
    },
  });
}

function hydrateInlineImage(img: HTMLImageElement, parent: ParentNode, meta: BlurHashMeta): void {
  const canvas = createOverlayCanvas(meta);
  if (!canvas) return;

  const prevOpacity = img.style.opacity ?? "";
  const prevAspectRatio = img.style.aspectRatio;
  const prevWidthStyle = img.style.width;
  let appliedTempAspectRatio = false;
  let appliedTempWidth = false;

  img.dataset.rinBlurhashHydrated = "1";
  img.style.opacity = "0";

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
  const radius = readComputedBorderRadius(img);
  if (radius) {
    wrapper.style.borderRadius = radius;
  }

  const progress = createProgressBar();
  parent.insertBefore(wrapper, img);
  wrapper.appendChild(img);
  wrapper.appendChild(canvas);
  wrapper.appendChild(progress);
  const stopObserving = observeProgressActivation(img, progress);

  bindDecodeReveal({
    img,
    canvas,
    progress,
    prevOpacity,
    stopObserving,
    onCleanup: () => {
      if (appliedTempWidth) {
        img.style.width = prevWidthStyle;
      }
      if (appliedTempAspectRatio) {
        img.style.aspectRatio = prevAspectRatio ?? "";
      }
      canvas.remove();
      if (wrapper.parentNode && img.parentNode === wrapper) {
        wrapper.parentNode.insertBefore(img, wrapper);
        wrapper.remove();
      }
    },
  });
}

function hydrateSingleImage(img: HTMLImageElement): void {
  applyImageFragmentDimensionsToElement(img);
  if (img.dataset.rinBlurhashDisabled === "1") return;
  if (img.dataset.rinBlurhashHydrated === "1" || img.dataset.rinBlurhash === "1") return;
  if (img.complete && img.naturalWidth > 0) {
    img.dataset.rinBlurhashHydrated = "1";
    img.dataset.rinBlurhashLoaded = "1";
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
  pruneDisconnectedBlurHashTargets();
  const targets = images ?? document.querySelectorAll<HTMLImageElement>(BLURHASH_IMAGE_SELECTOR);
  for (const img of targets) {
    hydrateSingleImage(img);
  }
}
