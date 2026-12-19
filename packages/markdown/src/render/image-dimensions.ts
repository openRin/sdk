import { Renderer, type Tokens } from "marked";

export interface ImageFragmentDimensions {
  width?: number;
  height?: number;
}

const MAX_IMAGE_FRAGMENT_DIMENSION = 8192;
const POSITIVE_INT_RE = /^[1-9]\d*$/;

function parseDimensionValue(raw: string): number | undefined {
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

  const fragment = href.slice(hashIdx + 1);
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

export function renderMarkdownImage(this: Renderer, token: Tokens.Image): string {
  const html = Renderer.prototype.image.call(this, token);
  if (!html.startsWith("<img ") || !html.endsWith(">")) {
    return html;
  }
  const { width, height } = parseImageFragmentDimensions(token.href);
  if (width === undefined && height === undefined) {
    return html;
  }
  let attrs = "";
  if (width !== undefined) attrs += ` width="${width}"`;
  if (height !== undefined) attrs += ` height="${height}"`;
  return `${html.slice(0, -1)}${attrs}>`;
}
