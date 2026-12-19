import { decodeBlurHash, parseBlurHashFragment } from "@openrin/ui/blurhash";
import { applyImageFragmentDimensionsToElement } from "./image-fragment-dimensions.ts";

const DECODE_WIDTH = 32;
const MIN_DECODE_HEIGHT = 8;
const MAX_DECODE_HEIGHT = 32;
const DEFAULT_DECODE_HEIGHT = 24;
const FADE_OUT_MS = 240;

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

function hydrateSingleImage(img: HTMLImageElement): void {
  applyImageFragmentDimensionsToElement(img);
  if (img.dataset.rinBlurhash === "1") return;
  if (img.complete && img.naturalWidth > 0) {
    img.dataset.rinBlurhash = "1";
    return;
  }

  const rawSrc = img.getAttribute("src") || img.src || "";
  const meta = parseBlurHashFragment(rawSrc);
  if (!meta) return;

  const parent = img.parentNode;
  if (!parent) return;

  const { w, h } = computeDecodeSize(meta.width, meta.height);
  let pixels: Uint8ClampedArray;
  try {
    pixels = decodeBlurHash(meta.hash, w, h);
  } catch {
    return;
  }

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const imageData = ctx.createImageData(w, h);
  imageData.data.set(pixels);
  ctx.putImageData(imageData, 0, 0);

  img.dataset.rinBlurhash = "1";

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

  canvas.className = "rin-blurhash-canvas";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.position = "absolute";
  canvas.style.inset = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.pointerEvents = "none";
  canvas.style.transition = `opacity ${FADE_OUT_MS}ms ease`;
  canvas.style.opacity = "1";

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

export function hydrateBlurHashImages(images?: Iterable<HTMLImageElement>): void {
  if (typeof document === "undefined") return;
  const targets = images ?? document.querySelectorAll<HTMLImageElement>('img[src*="#blurhash="]');
  for (const img of targets) {
    hydrateSingleImage(img);
  }
}
