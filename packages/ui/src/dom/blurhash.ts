import { decodeBlurHash, encodeBlurHash, isValidBlurHash } from "./blurhash-codec.ts";

export { decodeBlurHash, encodeBlurHash, isValidBlurHash };

export interface BlurHashMeta {
  hash: string;
  width?: number;
  height?: number;
}

function safeDecodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(n);
}

/**
 * Parse `#blurhash=<hash>&width=<w>&height=<h>` from an image URL.
 * Preserves literal `+` and `=` characters inside Base83 BlurHash strings.
 */
export function parseBlurHashFragment(url: string): BlurHashMeta | null {
  if (!url) return null;
  const hashIdx = url.indexOf("#");
  if (hashIdx === -1) return null;

  const fragment = url.slice(hashIdx + 1).replace(/&amp;/gi, "&");
  if (!fragment) return null;

  let hash: string | undefined;
  let width: number | undefined;
  let height: number | undefined;

  for (const part of fragment.split("&")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim().toLowerCase();
    const rawVal = part.slice(eqIdx + 1);
    if (key === "blurhash") {
      hash = safeDecodeComponent(rawVal);
    } else if (key === "width" || key === "w") {
      width = parsePositiveInt(safeDecodeComponent(rawVal));
    } else if (key === "height" || key === "h") {
      height = parsePositiveInt(safeDecodeComponent(rawVal));
    }
  }

  if (!hash || hash.length < 6 || !isValidBlurHash(hash)) {
    return null;
  }

  return {
    hash,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

/**
 * Append `#blurhash=...&width=...&height=...` safely, replacing any existing
 * BlurHash fragment while URL-encoding special Base83 characters (`#`, `?`, `%`, etc.).
 */
export function appendBlurHashFragment(url: string, meta: BlurHashMeta): string {
  if (!meta.hash) return url;
  const hashIdx = url.indexOf("#");
  const base = hashIdx === -1 ? url : url.slice(0, hashIdx);
  const parts = [`blurhash=${encodeURIComponent(meta.hash)}`];
  if (meta.width !== undefined && Number.isFinite(meta.width) && meta.width > 0) {
    parts.push(`width=${Math.round(meta.width)}`);
  }
  if (meta.height !== undefined && Number.isFinite(meta.height) && meta.height > 0) {
    parts.push(`height=${Math.round(meta.height)}`);
  }
  return `${base}#${parts.join("&")}`;
}

async function loadBlobDrawable(blob: Blob): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
} | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall through to HTMLImageElement loader
    }
  }

  if (typeof Image === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    return null;
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch {
    URL.revokeObjectURL(objectUrl);
    return null;
  }
}

/**
 * Browser-only helper that downscales a raster image `Blob` to <= 32px on its
 * longest edge and computes its BlurHash (4x3 components) + natural dimensions.
 * Returns `null` safely in non-browser environments or for unsupported formats (e.g. SVG).
 */
export async function encodeImageFileBlurHash(
  file: Blob,
): Promise<{ hash: string; width: number; height: number } | null> {
  if (typeof document === "undefined") return null;
  const mime = (file.type || "").toLowerCase();
  if (mime === "image/svg+xml" || (mime && !mime.startsWith("image/"))) {
    return null;
  }

  const loaded = await loadBlobDrawable(file);
  if (!loaded) return null;

  try {
    const { source, width, height } = loaded;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return null;
    }

    const maxDim = 32;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(source, 0, 0, targetW, targetH);
    const imageData = ctx.getImageData(0, 0, targetW, targetH);
    const hash = encodeBlurHash(imageData.data, targetW, targetH, 4, 3);
    return { hash, width, height };
  } catch {
    return null;
  } finally {
    loaded.cleanup();
  }
}
