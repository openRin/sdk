import {
  extractBlurHashFragmentFromUrl,
  lookupBlurHashForUrl,
  type MediaBlurHashEntry,
  type MediaBlurHashLookup,
} from "./media-blurhash.ts";
import {
  type ImageDisplaySize,
  isTransformableBlobUrl,
  MEDIA_VARIANT_PRESETS,
  type MediaVariantDTO,
  pickPresetForWidth,
} from "./media-variants-core.ts";

export * from "./media-blurhash.ts";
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

export function appendWidthParam(url: string, width: number): string {
  const hashIdx = url.indexOf("#");
  const base = hashIdx === -1 ? url : url.slice(0, hashIdx);
  const fragment = hashIdx === -1 ? "" : url.slice(hashIdx);
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}w=${width}${fragment}`;
}

function attachUrlFragment(url: string, fragment: string): string {
  if (!fragment || url.includes("#")) return url;
  return `${url}${fragment}`;
}

export function resolveImageSource(
  src: string,
  options?: { size?: ImageDisplaySize; variants?: readonly MediaVariantDTO[] },
): { src: string; srcset?: string; originalSrc: string } {
  const trimmed = src.trim();
  if (!trimmed || options?.size === "full") {
    return { src: trimmed || src, originalSrc: trimmed || src };
  }

  const hashIdx = trimmed.indexOf("#");
  const fragment = hashIdx === -1 ? "" : trimmed.slice(hashIdx);
  const targetWidth = resolveTargetWidth(options?.size);
  const variants = options?.variants;

  if (variants && variants.length > 0) {
    const sorted = [...variants].sort((a, b) => a.width - b.width);
    const chosen = sorted.find((v) => v.width >= targetWidth) ?? sorted[sorted.length - 1]!;
    const srcset = sorted
      .map((v) => `${attachUrlFragment(v.url, fragment)} ${v.width}w`)
      .join(", ");
    return {
      src: attachUrlFragment(chosen.url, fragment),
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

export interface RewriteResponsiveImagesOptions {
  blurhashLookup?: MediaBlurHashLookup;
  blurhashEnabled?: boolean;
}

const STRIP_BLURHASH_ATTR_RE = /\s+data-rin-blurhash(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi;

function resolveBlurHashMetaForImg(
  decodedSrc: string,
  lookup?: MediaBlurHashLookup,
): MediaBlurHashEntry | undefined {
  const fromLookup = lookupBlurHashForUrl(decodedSrc, lookup);
  const fromFragment = extractBlurHashFragmentFromUrl(decodedSrc);
  if (!fromLookup && !fromFragment) return undefined;
  const blurhash = fromLookup?.blurhash?.trim() || fromFragment?.blurhash?.trim() || undefined;
  const width =
    typeof fromLookup?.width === "number" && fromLookup.width > 0
      ? Math.round(fromLookup.width)
      : typeof fromFragment?.width === "number" && fromFragment.width > 0
        ? Math.round(fromFragment.width)
        : undefined;
  const height =
    typeof fromLookup?.height === "number" && fromLookup.height > 0
      ? Math.round(fromLookup.height)
      : typeof fromFragment?.height === "number" && fromFragment.height > 0
        ? Math.round(fromFragment.height)
        : undefined;
  if (!blurhash && width === undefined && height === undefined) return undefined;
  return {
    ...(blurhash ? { blurhash } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

export function rewriteResponsiveImagesInHtml(
  html: string,
  size: ImageDisplaySize = "lg",
  variantsLookup?: MediaVariantsLookup,
  options?: RewriteResponsiveImagesOptions,
): string {
  if (!html?.includes("<img")) {
    return html;
  }

  const blurhashEnabled = options?.blurhashEnabled !== false;
  const defaultSizes =
    size === "md" ? "(max-width: 768px) 100vw, 768px" : "(max-width: 768px) 100vw, 820px";

  return html.replace(/<img\b([^>]*)>/gi, (fullTag, rawAttrs: string) => {
    const alreadyRewritten = /\bdata-rin-original-src\s*=/i.test(rawAttrs);
    if (alreadyRewritten) {
      if (!blurhashEnabled) {
        if (!/\bdata-rin-blurhash\b/i.test(rawAttrs)) {
          return fullTag;
        }
        const stripped = rawAttrs.replace(STRIP_BLURHASH_ATTR_RE, "").trim();
        return `<img ${stripped}>`;
      }
      if (/\bdata-rin-blurhash\s*=/i.test(rawAttrs)) {
        return fullTag;
      }
      const origMatch = rawAttrs.match(
        /\bdata-rin-original-src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
      );
      const srcFallbackMatch = rawAttrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const candidateRaw =
        origMatch?.[1] ??
        origMatch?.[2] ??
        origMatch?.[3] ??
        srcFallbackMatch?.[1] ??
        srcFallbackMatch?.[2] ??
        srcFallbackMatch?.[3] ??
        "";
      const candidateSrc = decodeBasicHtmlEntities(candidateRaw);
      if (!candidateSrc) {
        return fullTag;
      }
      const blurMeta = resolveBlurHashMetaForImg(candidateSrc, options?.blurhashLookup);
      if (!blurMeta) {
        return fullTag;
      }
      const backfill: string[] = [];
      if (blurMeta.blurhash) {
        backfill.push(`data-rin-blurhash="${escapeHtmlAttr(blurMeta.blurhash)}"`);
      }
      if (
        typeof blurMeta.width === "number" &&
        blurMeta.width > 0 &&
        !/(?:^|\s)width\s*=/i.test(rawAttrs)
      ) {
        backfill.push(`width="${Math.round(blurMeta.width)}"`);
      }
      if (
        typeof blurMeta.height === "number" &&
        blurMeta.height > 0 &&
        !/(?:^|\s)height\s*=/i.test(rawAttrs)
      ) {
        backfill.push(`height="${Math.round(blurMeta.height)}"`);
      }
      if (backfill.length === 0) {
        return fullTag;
      }
      return `<img ${rawAttrs.trimEnd().trimStart()} ${backfill.join(" ")}>`;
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
    const hasVariantRewrite = Boolean(
      resolved && (resolved.src !== resolved.originalSrc || resolved.srcset),
    );

    let updatedAttrs = rawAttrs;
    let changed = false;
    if (!blurhashEnabled && /\bdata-rin-blurhash\b/i.test(updatedAttrs)) {
      updatedAttrs = updatedAttrs.replace(STRIP_BLURHASH_ATTR_RE, "");
      changed = true;
    }

    const extra: string[] = [];
    if (hasVariantRewrite && resolved) {
      updatedAttrs = updatedAttrs.replace(
        /\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
        `src="${escapeHtmlAttr(resolved.src)}"`,
      );
      extra.push(`data-rin-original-src="${escapeHtmlAttr(resolved.originalSrc)}"`);
      if (resolved.srcset && !/\bsrcset\s*=/i.test(updatedAttrs)) {
        extra.push(`srcset="${escapeHtmlAttr(resolved.srcset)}"`);
        if (!/\bsizes\s*=/i.test(updatedAttrs)) {
          extra.push(`sizes="${defaultSizes}"`);
        }
      }
      if (!/\bloading\s*=/i.test(updatedAttrs)) {
        extra.push('loading="lazy"');
      }
      if (!/\bdecoding\s*=/i.test(updatedAttrs)) {
        extra.push('decoding="async"');
      }
      changed = true;
    }

    if (blurhashEnabled) {
      const blurMeta = resolveBlurHashMetaForImg(decodedSrc, options?.blurhashLookup);
      if (blurMeta) {
        if (blurMeta.blurhash && !/\bdata-rin-blurhash\s*=/i.test(updatedAttrs)) {
          extra.push(`data-rin-blurhash="${escapeHtmlAttr(blurMeta.blurhash)}"`);
        }
        if (
          typeof blurMeta.width === "number" &&
          blurMeta.width > 0 &&
          !/(?:^|\s)width\s*=/i.test(updatedAttrs)
        ) {
          extra.push(`width="${Math.round(blurMeta.width)}"`);
        }
        if (
          typeof blurMeta.height === "number" &&
          blurMeta.height > 0 &&
          !/(?:^|\s)height\s*=/i.test(updatedAttrs)
        ) {
          extra.push(`height="${Math.round(blurMeta.height)}"`);
        }
      }
    }

    if (!changed && extra.length === 0) {
      return fullTag;
    }
    const suffix = extra.length > 0 ? ` ${extra.join(" ")}` : "";
    updatedAttrs = `${updatedAttrs.trimEnd()}${suffix}`;
    return `<img ${updatedAttrs.trimStart()}>`;
  });
}
