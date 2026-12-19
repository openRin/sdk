export type MediaVariantPreset = "sm" | "md" | "lg";
export type ImageDisplaySize = "xs" | "sm" | "md" | "lg" | "full" | number;

export interface MediaVariantPresetSpec {
  preset: MediaVariantPreset;
  maxWidth: number;
  quality: number;
}

export const MEDIA_VARIANT_PRESETS: readonly MediaVariantPresetSpec[] = [
  { preset: "sm", maxWidth: 320, quality: 80 },
  { preset: "md", maxWidth: 768, quality: 82 },
  { preset: "lg", maxWidth: 1440, quality: 84 },
] as const;

export const MIN_THUMBNAIL_SOURCE_WIDTH = MEDIA_VARIANT_PRESETS[0]!.maxWidth;

export interface MediaVariantDTO {
  id: number;
  assetId: number;
  preset: MediaVariantPreset;
  width: number;
  height: number;
  key: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export type BatchMediaCompressMode = "queue" | "async" | "browser";

export interface BatchMediaCompressJobStatus {
  id: string;
  mode: BatchMediaCompressMode;
  status: "running" | "completed" | "failed";
  total: number;
  completed: number;
  skipped: number;
  failed: number;
  generatedVariants: number;
  savedBytes: number;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  lastError?: string;
}

export interface BatchMediaCompressResponse {
  ok: boolean;
  mode: BatchMediaCompressMode;
  jobId: string;
  totalAssets: number;
  pendingAssetIds?: number[];
}

export interface BatchMediaCompressStatusResponse {
  job: BatchMediaCompressJobStatus | null;
  imagesBound: boolean;
  queueBound: boolean;
}

const COMPRESSIBLE_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const ANIMATED_IMAGE_MIMES = new Set(["image/gif"]);

export interface ImageCompressionCapabilities {
  allowAnimated?: boolean;
}

export function isCompressibleImageMime(
  mimeType: string,
  options?: ImageCompressionCapabilities,
): boolean {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (COMPRESSIBLE_IMAGE_MIMES.has(base)) {
    return true;
  }
  return Boolean(options?.allowAnimated && ANIMATED_IMAGE_MIMES.has(base));
}

export function needsThumbnailGeneration(
  asset: {
    mimeType: string;
    width?: number | null;
    variantCount?: number;
    variants?: readonly unknown[];
  },
  options?: ImageCompressionCapabilities,
): boolean {
  const existing = asset.variantCount ?? asset.variants?.length ?? 0;
  if (existing > 0) {
    return false;
  }
  const baseMime = asset.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const isCandidateMime =
    isCompressibleImageMime(baseMime, options) ||
    baseMime === "" ||
    baseMime === "application/octet-stream" ||
    baseMime === "binary/octet-stream";
  if (!isCandidateMime) {
    return false;
  }
  if (
    typeof asset.width === "number" &&
    asset.width > 0 &&
    asset.width <= MIN_THUMBNAIL_SOURCE_WIDTH
  ) {
    return false;
  }
  return true;
}

export function buildVariantStorageKey(originalKey: string, preset: MediaVariantPreset): string {
  const cleanKey = originalKey.replace(/^\/+/, "");
  return `_variants/${cleanKey}/${preset}.webp`;
}

export function pickPresetForWidth(width: number): MediaVariantPreset {
  if (width <= 320) return "sm";
  if (width <= 768) return "md";
  return "lg";
}

export function getFallbackPresetsForWidth(width: number): readonly MediaVariantPreset[] {
  if (width <= 320) return ["sm"];
  if (width <= 768) return ["md", "sm"];
  return ["lg", "md", "sm"];
}

export function selectTargetPresetsForDimensions(
  origWidth: number,
): Array<MediaVariantPresetSpec & { targetWidth: number }> {
  if (!Number.isFinite(origWidth) || origWidth <= 0) {
    return [];
  }
  const result: Array<MediaVariantPresetSpec & { targetWidth: number }> = [];
  for (const spec of MEDIA_VARIANT_PRESETS) {
    if (spec.preset === "sm" && origWidth > 0) {
      result.push({ ...spec, targetWidth: Math.min(origWidth, spec.maxWidth) });
    } else if (spec.preset === "md" && origWidth > 320) {
      result.push({ ...spec, targetWidth: Math.min(origWidth, spec.maxWidth) });
    } else if (spec.preset === "lg" && origWidth > 768) {
      result.push({ ...spec, targetWidth: Math.min(origWidth, spec.maxWidth) });
    }
  }
  return result;
}

export function isTransformableBlobUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (!(trimmed.startsWith("/blob/") || /^https?:\/\/[^/]+\/blob\//i.test(trimmed))) {
    return false;
  }
  const withoutHash = trimmed.split("#")[0] ?? "";
  const [pathPart, queryPart = ""] = withoutHash.split("?");
  if (!pathPart) return false;
  const lowerPath = pathPart.toLowerCase();
  if (
    lowerPath.endsWith(".svg") ||
    lowerPath.endsWith(".ico") ||
    lowerPath.includes("/_variants/") ||
    lowerPath.includes("/_site/")
  ) {
    return false;
  }
  if (queryPart) {
    const sp = new URLSearchParams(queryPart);
    if (sp.has("w") || sp.has("width")) {
      return false;
    }
  }
  return true;
}
