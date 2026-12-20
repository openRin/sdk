export interface MediaBlurHashEntry {
  blurhash?: string | null;
  width?: number | null;
  height?: number | null;
}

export type MediaBlurHashLookup =
  ReadonlyMap<string, MediaBlurHashEntry> | Readonly<Record<string, MediaBlurHashEntry>>;

const POSITIVE_INT_RE = /^[1-9]\d*$/;
const MAX_DIMENSION = 16384;

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const decoded = raw.includes("%") ? safeDecode(raw) : raw;
  if (!POSITIVE_INT_RE.test(decoded)) return undefined;
  const value = Number.parseInt(decoded, 10);
  if (!Number.isFinite(value) || value < 1 || value > MAX_DIMENSION) return undefined;
  return value;
}

const BLOB_VARIANT_PATH_RE =
  /^\/blob\/_variants\/(.+)\/(?:xs|sm|md|lg|xl|thumb|original)\.[a-z0-9]+$/i;

function extractBlobPathnameForBlurHash(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/blob/")) {
    return trimmed.split(/[?#]/)[0] ?? null;
  }
  const match = trimmed.match(/^https?:\/\/[^/]+(\/blob\/[^?#]*)/i);
  return match?.[1] ?? null;
}

export function extractOriginalBlobFromVariantPath(blobPath: string): string | null {
  const match = blobPath.match(BLOB_VARIANT_PATH_RE);
  return match?.[1] ? `/blob/${match[1]}` : null;
}

export function extractBlurHashFragmentFromUrl(url: string): MediaBlurHashEntry | undefined {
  if (!url) return undefined;
  const hashIdx = url.indexOf("#");
  if (hashIdx === -1) return undefined;

  const fragment = url.slice(hashIdx + 1).replace(/&amp;/gi, "&");
  if (!fragment) return undefined;

  let blurhash: string | undefined;
  let width: number | undefined;
  let height: number | undefined;

  for (const part of fragment.split("&")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim().toLowerCase();
    const rawVal = part.slice(eqIdx + 1);
    if (key === "blurhash") {
      const candidate = safeDecode(rawVal).trim();
      if (candidate.length >= 6) {
        blurhash = candidate;
      }
    } else if (key === "width" || key === "w") {
      const parsed = parsePositiveInt(rawVal);
      if (parsed !== undefined) width = parsed;
    } else if (key === "height" || key === "h") {
      const parsed = parsePositiveInt(rawVal);
      if (parsed !== undefined) height = parsed;
    }
  }

  if (!blurhash && width === undefined && height === undefined) {
    return undefined;
  }
  return {
    ...(blurhash ? { blurhash } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

function readBlurHashLookupEntry(
  lookup: MediaBlurHashLookup,
  key: string,
): MediaBlurHashEntry | undefined {
  if (typeof (lookup as ReadonlyMap<string, MediaBlurHashEntry>).get === "function") {
    return (lookup as ReadonlyMap<string, MediaBlurHashEntry>).get(key);
  }
  const rec = lookup as Readonly<Record<string, MediaBlurHashEntry>>;
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

export function lookupBlurHashForUrl(
  url: string,
  lookup?: MediaBlurHashLookup,
): MediaBlurHashEntry | undefined {
  if (!lookup) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;

  const candidates = new Set<string>([trimmed]);
  const withoutQuery = trimmed.split(/[?#]/)[0];
  if (withoutQuery) {
    candidates.add(withoutQuery);
  }
  const blobPath = extractBlobPathnameForBlurHash(trimmed);
  if (blobPath) {
    candidates.add(blobPath);
    const parentBlob = extractOriginalBlobFromVariantPath(blobPath);
    if (parentBlob) {
      candidates.add(parentBlob);
    }
  }

  for (const key of candidates) {
    const found = readBlurHashLookupEntry(lookup, key);
    if (found && (found.blurhash || found.width || found.height)) {
      return found;
    }
  }
  return undefined;
}

export function buildMediaBlurHashLookup(
  entries: Iterable<{
    url: string;
    blurhash?: string | null;
    width?: number | null;
    height?: number | null;
  }>,
): Map<string, MediaBlurHashEntry> {
  const map = new Map<string, MediaBlurHashEntry>();
  for (const entry of entries) {
    const hash = entry.blurhash?.trim() || undefined;
    const width =
      typeof entry.width === "number" && Number.isFinite(entry.width) && entry.width > 0
        ? Math.round(entry.width)
        : undefined;
    const height =
      typeof entry.height === "number" && Number.isFinite(entry.height) && entry.height > 0
        ? Math.round(entry.height)
        : undefined;
    if (!hash && width === undefined && height === undefined) continue;
    const trimmed = entry.url.trim();
    if (!trimmed) continue;
    const normalized: MediaBlurHashEntry = {
      ...(hash ? { blurhash: hash } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    };
    map.set(trimmed, normalized);
    const blobPath = extractBlobPathnameForBlurHash(trimmed);
    if (blobPath && !map.has(blobPath)) {
      map.set(blobPath, normalized);
    }
  }
  return map;
}
