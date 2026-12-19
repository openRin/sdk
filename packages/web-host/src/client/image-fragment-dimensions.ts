export interface ImageFragmentDimensions {
  width?: number;
  height?: number;
}

const MAX_IMAGE_FRAGMENT_DIMENSION = 8192;
const INLINE_SMALL_IMAGE_MAX = 128;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const INLINE_CONTAINERS = new Set(["P", "LI", "TD", "TH", "SPAN"]);

function parseDimensionValue(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  let decoded = raw;
  if (raw.includes("%")) {
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return undefined;
    }
  }
  if (!POSITIVE_INT_RE.test(decoded)) {
    return undefined;
  }
  const value = Number.parseInt(decoded, 10);
  if (!Number.isFinite(value) || value < 1 || value > MAX_IMAGE_FRAGMENT_DIMENSION) {
    return undefined;
  }
  return value;
}

/**
 * Parses explicit image dimensions from URL hash fragments such as
 * `#&width=48&height=48`, `#width=200`, or `#blurhash=...&width=150&height=150`.
 * Accepts only finite positive integers in `1..8192`.
 */
export function parseImageFragmentDimensions(href: string): ImageFragmentDimensions {
  if (!href) return {};
  const hashIdx = href.indexOf("#");
  if (hashIdx === -1) return {};

  const fragment = href.slice(hashIdx + 1).replace(/&amp;/gi, "&");
  if (!fragment) return {};

  let width: number | undefined;
  let height: number | undefined;

  for (const part of fragment.split("&")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim().toLowerCase();
    const rawVal = part.slice(eqIdx + 1);
    if (key === "width") {
      const parsed = parseDimensionValue(rawVal);
      if (parsed !== undefined) width = parsed;
    } else if (key === "height") {
      const parsed = parseDimensionValue(rawVal);
      if (parsed !== undefined) height = parsed;
    }
  }

  const dims: ImageFragmentDimensions = {};
  if (width !== undefined) dims.width = width;
  if (height !== undefined) dims.height = height;
  return dims;
}

function isInlineSmallImage(img: HTMLImageElement, width?: number, height?: number): boolean {
  if (!width || !height || width > INLINE_SMALL_IMAGE_MAX || height > INLINE_SMALL_IMAGE_MAX) {
    return false;
  }
  const parent = img.parentElement;
  const host = parent && parent.tagName.toUpperCase() === "A" ? parent : img;
  const container = host.parentElement;
  if (!container || !INLINE_CONTAINERS.has(container.tagName.toUpperCase())) {
    return false;
  }
  const childNodes = (container as { childNodes?: Iterable<Node> }).childNodes;
  if (childNodes) {
    for (const node of childNodes) {
      if (node === (host as unknown as Node)) continue;
      if (node.nodeType === 3 && (node.textContent ?? "").trim().length > 0) return true;
      if (node.nodeType === 1) return true;
    }
    return false;
  }
  return container.children.length > 1 || (container.textContent ?? "").trim().length > 0;
}

export function applyImageFragmentDimensionsToElement(
  img: HTMLImageElement,
): ImageFragmentDimensions {
  const rawSrc = img.getAttribute("src") || img.src || "";
  const dims = parseImageFragmentDimensions(rawSrc);
  if (dims.width !== undefined && !img.getAttribute("width")) {
    img.setAttribute("width", String(dims.width));
  }
  if (dims.height !== undefined && !img.getAttribute("height")) {
    img.setAttribute("height", String(dims.height));
  }
  const effectiveWidth = dims.width ?? parseDimensionValue(img.getAttribute("width"));
  const effectiveHeight = dims.height ?? parseDimensionValue(img.getAttribute("height"));
  if (isInlineSmallImage(img, effectiveWidth, effectiveHeight)) {
    img.dataset.rinInline = "1";
  }
  return dims;
}

export function applyImageFragmentDimensions(images?: Iterable<HTMLImageElement>): void {
  if (typeof document === "undefined") return;
  const targets = images ?? document.querySelectorAll<HTMLImageElement>('img[src*="#"]');
  for (const img of targets) {
    applyImageFragmentDimensionsToElement(img);
  }
}
