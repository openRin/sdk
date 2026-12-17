import {
  buildVariantStorageKey,
  getFallbackPresetsForWidth,
  type ImageDisplaySize,
  isCompressibleImageMime,
  isTransformableBlobUrl,
  MEDIA_VARIANT_PRESETS,
  type MediaVariantDTO,
  type MediaVariantPreset,
  MIN_THUMBNAIL_SOURCE_WIDTH,
  needsThumbnailGeneration,
  pickPresetForWidth,
  selectTargetPresetsForDimensions,
} from "./media-variants-core.ts";

export * from "./media-variants-core.ts";

function resolveTargetWidth(size: ImageDisplaySize | undefined): number {
  if (typeof size === "number" && Number.isFinite(size) && size > 0) {
    return size;
  }
  switch (size) {
    case "xs":
      return 160;
    case "sm":
      return 320;
    case "lg":
      return 1440;
    default:
      return 768;
  }
}

function appendWidthParam(url: string, width: number): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}w=${width}`;
}

export function resolveImageSource(
  src: string,
  options?: { size?: ImageDisplaySize; variants?: readonly MediaVariantDTO[] },
): { src: string; srcset?: string; originalSrc: string } {
  const trimmed = src.trim();
  if (!trimmed || options?.size === "full") {
    return { src: trimmed || src, originalSrc: trimmed || src };
  }

  const targetWidth = resolveTargetWidth(options?.size);
  const variants = options?.variants;

  if (variants && variants.length > 0) {
    const sorted = [...variants].sort((a, b) => a.width - b.width);
    const chosen = sorted.find((v) => v.width >= targetWidth) ?? sorted[sorted.length - 1]!;
    const srcset = sorted.map((v) => `${v.url} ${v.width}w`).join(", ");
    return {
      src: chosen.url,
      srcset,
      originalSrc: trimmed,
    };
  }

  if (isTransformableBlobUrl(trimmed)) {
    const preset = pickPresetForWidth(targetWidth);
    const presetWidth = MEDIA_VARIANT_PRESETS.find((p) => p.preset === preset)?.maxWidth ?? 768;
    const resolvedUrl = appendWidthParam(trimmed, presetWidth);

    let srcset: string | undefined;
    if (options?.size === "xs" || targetWidth <= 160) {
      srcset = undefined;
    } else if (preset === "sm") {
      srcset = `${appendWidthParam(trimmed, 320)} 320w, ${appendWidthParam(trimmed, 768)} 768w`;
    } else if (preset === "md") {
      srcset = `${appendWidthParam(trimmed, 320)} 320w, ${appendWidthParam(trimmed, 768)} 768w, ${appendWidthParam(trimmed, 1440)} 1440w`;
    } else {
      srcset = `${appendWidthParam(trimmed, 768)} 768w, ${appendWidthParam(trimmed, 1440)} 1440w`;
    }

    return {
      src: resolvedUrl,
      ...(srcset ? { srcset } : {}),
      originalSrc: trimmed,
    };
  }

  return { src: trimmed, originalSrc: trimmed };
}

export type MediaVariantsLookup =
  | ReadonlyMap<string, readonly MediaVariantDTO[]>
  | Readonly<Record<string, readonly MediaVariantDTO[]>>;

function decodeBasicHtmlEntities(val: string): string {
  return val
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function extractBlobPathname(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/blob/")) {
    return trimmed.split(/[?#]/)[0] ?? null;
  }
  const match = trimmed.match(/^https?:\/\/[^/]+(\/blob\/[^?#]*)/i);
  return match?.[1] ?? null;
}

function readLookupEntry(
  lookup: MediaVariantsLookup,
  key: string,
): readonly MediaVariantDTO[] | undefined {
  if (typeof (lookup as ReadonlyMap<string, readonly MediaVariantDTO[]>).get === "function") {
    return (lookup as ReadonlyMap<string, readonly MediaVariantDTO[]>).get(key);
  }
  return (lookup as Readonly<Record<string, readonly MediaVariantDTO[]>>)[key];
}

export function lookupVariantsForUrl(
  url: string,
  lookup?: MediaVariantsLookup,
): readonly MediaVariantDTO[] | undefined {
  if (!lookup) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;

  const candidates = new Set<string>([trimmed]);
  const withoutQuery = trimmed.split(/[?#]/)[0];
  if (withoutQuery) {
    candidates.add(withoutQuery);
  }
  const blobPathname = extractBlobPathname(trimmed);
  if (blobPathname) {
    candidates.add(blobPathname);
  }

  for (const key of candidates) {
    const found = readLookupEntry(lookup, key);
    if (found && found.length > 0) {
      return found;
    }
  }
  return undefined;
}

export function buildMediaVariantsLookup(
  entries: Iterable<{ url: string; variants?: readonly MediaVariantDTO[] }>,
): Map<string, readonly MediaVariantDTO[]> {
  const map = new Map<string, readonly MediaVariantDTO[]>();
  for (const entry of entries) {
    const variants = entry.variants;
    if (!variants || variants.length === 0) continue;
    const trimmed = entry.url.trim();
    if (!trimmed) continue;
    map.set(trimmed, variants);
    const blobPath = extractBlobPathname(trimmed);
    if (blobPath && !map.has(blobPath)) {
      map.set(blobPath, variants);
    }
  }
  return map;
}

function escapeHtmlAttr(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function rewriteResponsiveImagesInHtml(
  html: string,
  size: ImageDisplaySize = "lg",
  variantsLookup?: MediaVariantsLookup,
): string {
  if (!html?.includes("<img")) {
    return html;
  }

  const defaultSizes =
    size === "md" ? "(max-width: 768px) 100vw, 768px" : "(max-width: 768px) 100vw, 820px";

  return html.replace(/<img\b([^>]*)>/gi, (fullTag, rawAttrs: string) => {
    if (/\bdata-rin-original-src\s*=/i.test(rawAttrs)) {
      return fullTag;
    }

    const srcMatch = rawAttrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? "";
    const decodedSrc = decodeBasicHtmlEntities(rawSrc);
    if (!decodedSrc) {
      return fullTag;
    }

    const matchedVariants = lookupVariantsForUrl(decodedSrc, variantsLookup);
    const resolved =
      matchedVariants && matchedVariants.length > 0
        ? resolveImageSource(decodedSrc, { size, variants: matchedVariants })
        : isTransformableBlobUrl(decodedSrc)
          ? resolveImageSource(decodedSrc, { size })
          : null;

    if (!resolved || (resolved.src === resolved.originalSrc && !resolved.srcset)) {
      return fullTag;
    }

    const hasSrcset = /\bsrcset\s*=/i.test(rawAttrs);
    const hasSizes = /\bsizes\s*=/i.test(rawAttrs);
    const hasLoading = /\bloading\s*=/i.test(rawAttrs);
    const hasDecoding = /\bdecoding\s*=/i.test(rawAttrs);

    let updatedAttrs = rawAttrs.replace(
      /\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
      `src="${escapeHtmlAttr(resolved.src)}"`,
    );

    const extra: string[] = [`data-rin-original-src="${escapeHtmlAttr(resolved.originalSrc)}"`];
    if (resolved.srcset && !hasSrcset) {
      extra.push(`srcset="${escapeHtmlAttr(resolved.srcset)}"`);
      if (!hasSizes) {
        extra.push(`sizes="${defaultSizes}"`);
      }
    }
    if (!hasLoading) {
      extra.push('loading="lazy"');
    }
    if (!hasDecoding) {
      extra.push('decoding="async"');
    }

    updatedAttrs = `${updatedAttrs.trimEnd()} ${extra.join(" ")}`;
    return `<img ${updatedAttrs.trimStart()}>`;
  });
}
