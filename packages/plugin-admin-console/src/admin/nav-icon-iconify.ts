import {
  BoundedLruCache,
  fetchIconifyHostWithFallback,
  isAbortError,
  readResponseTextLimited,
} from "./nav-icon-iconify-cache.ts";
import {
  buildSvgFromIconifyJson,
  DEFAULT_ICONIFY_PREFIXES,
  DEFAULT_SUGGESTED_ICONS,
  dedupeIconifyResults,
  deriveActiveVariantName,
  type IconifyJsonPayload,
  type ParsedIconifyName,
  parseIconifyName,
  resolveIconifyEntry,
  sanitizeInlineSvg,
} from "./nav-icon-iconify-svg.ts";

export {
  buildSvgFromIconifyJson,
  DEFAULT_ICONIFY_PREFIXES,
  DEFAULT_SUGGESTED_ICONS,
  dedupeIconifyResults,
  deriveActiveVariantName,
  type IconifyAliasData,
  type IconifyIconData,
  type IconifyJsonPayload,
  type ParsedIconifyName,
  parseIconifyName,
} from "./nav-icon-iconify-svg.ts";

export const ICONIFY_API_HOSTS = [
  "https://api.iconify.design",
  "https://api.simplesvg.com",
  "https://api.unisvg.com",
] as const;

export const ICONIFY_API_BASE = ICONIFY_API_HOSTS[0];

const BATCH_CHUNK_SIZE = 40;
const PREFIX_QUERY_RE = /^([a-z0-9-]+):(.*)$/i;
const ICONIFY_TIMEOUT_MS = 8_000;
const MAX_SEARCH_JSON_BYTES = 256 * 1024;
const MAX_BATCH_JSON_BYTES = 512 * 1024;
const MAX_SINGLE_SVG_BYTES = 64 * 1024;
const SVG_CACHE_MAX_ENTRIES = 500;
const SVG_CACHE_TTL_MS = 30 * 60 * 1000;
const SEARCH_CACHE_MAX_ENTRIES = 100;
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;

export interface IconifyIconPair {
  readonly icon: string;
  readonly activeIcon?: string;
}

const svgCache = new BoundedLruCache<string | null>(SVG_CACHE_MAX_ENTRIES, SVG_CACHE_TTL_MS);
const searchCache = new BoundedLruCache<string[]>(SEARCH_CACHE_MAX_ENTRIES, SEARCH_CACHE_TTL_MS);
let preferredHostIndex = 0;

export function clearIconifyCaches(): void {
  svgCache.clear();
  searchCache.clear();
  preferredHostIndex = 0;
}

export function getIconifyPreviewUrl(iconName: string, color = "#71717a"): string {
  const parsed = parseIconifyName(iconName);
  if (!parsed) return "";
  return `${ICONIFY_API_BASE}/${parsed.prefix}/${parsed.name}.svg?width=20&height=20&color=${encodeURIComponent(color)}`;
}

async function fetchIconifyWithFallback(
  pathAndQuery: string,
  signal?: AbortSignal,
): Promise<Response> {
  const { response, hostIndex } = await fetchIconifyHostWithFallback(
    ICONIFY_API_HOSTS,
    preferredHostIndex,
    pathAndQuery,
    ICONIFY_TIMEOUT_MS,
    signal,
  );
  preferredHostIndex = hostIndex;
  return response;
}

export async function searchIconifyIcons(query: string, signal?: AbortSignal): Promise<string[]> {
  const trimmed = query.trim();
  if (!trimmed) return [...DEFAULT_SUGGESTED_ICONS];

  const cacheKey = trimmed.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached) return [...cached];

  const exactParsed = parseIconifyName(trimmed);
  const exactName = exactParsed ? `${exactParsed.prefix}:${exactParsed.name}` : null;
  const prefixMatch = PREFIX_QUERY_RE.exec(trimmed);

  let pathAndQuery: string;
  if (prefixMatch) {
    const prefix = prefixMatch[1]!.toLowerCase();
    const rest = prefixMatch[2]!.trim().toLowerCase();
    if (!rest) return [];
    pathAndQuery = `/search?query=${encodeURIComponent(rest)}&prefix=${encodeURIComponent(prefix)}&limit=36`;
  } else {
    pathAndQuery = `/search?query=${encodeURIComponent(trimmed)}&prefixes=${DEFAULT_ICONIFY_PREFIXES.join(",")}&limit=36`;
  }

  const res = await fetchIconifyWithFallback(pathAndQuery, signal);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    if (exactName) return [exactName];
    throw new Error(`Iconify search failed with status ${res.status}`);
  }

  const rawText = await readResponseTextLimited(res, MAX_SEARCH_JSON_BYTES);
  if (rawText === null) {
    if (exactName) return [exactName];
    throw new Error("Iconify search response exceeded size limit");
  }
  const payload = JSON.parse(rawText) as { icons?: unknown };
  const rawIcons = Array.isArray(payload.icons)
    ? payload.icons.filter((item): item is string => typeof item === "string")
    : [];

  if (exactName && !rawIcons.some((item) => item.toLowerCase() === exactName)) {
    rawIcons.unshift(exactName);
  }
  const deduped = dedupeIconifyResults(rawIcons, trimmed);
  searchCache.set(cacheKey, deduped);
  return [...deduped];
}

async function fetchBatchInternal(
  iconNames: readonly string[],
  signal?: AbortSignal,
): Promise<{ result: Record<string, string | null>; unexpectedFailures: Set<string> }> {
  const result: Record<string, string | null> = {};
  const unexpectedFailures = new Set<string>();
  const byPrefix = new Map<string, string[]>();
  const seenUncached = new Set<string>();
  const pending: Array<{ raw: string; normalized: string }> = [];

  for (const raw of iconNames) {
    const parsed = parseIconifyName(raw);
    if (!parsed) {
      result[raw] = null;
      continue;
    }
    const normalized = `${parsed.prefix}:${parsed.name}`;
    if (svgCache.has(normalized)) {
      result[raw] = svgCache.get(normalized) ?? null;
      continue;
    }
    pending.push({ raw, normalized });
    if (!seenUncached.has(normalized)) {
      seenUncached.add(normalized);
      const list = byPrefix.get(parsed.prefix);
      if (list) list.push(parsed.name);
      else byPrefix.set(parsed.prefix, [parsed.name]);
    }
  }

  const tasks: Array<Promise<void>> = [];
  for (const [prefix, names] of byPrefix) {
    for (let i = 0; i < names.length; i += BATCH_CHUNK_SIZE) {
      const chunk = names.slice(i, i + BATCH_CHUNK_SIZE);
      tasks.push(
        (async () => {
          const pathAndQuery = `/${prefix}.json?icons=${chunk.map(encodeURIComponent).join(",")}`;
          try {
            const res = await fetchIconifyWithFallback(pathAndQuery, signal);
            if (res.status === 404) {
              await res.body?.cancel().catch(() => {});
              for (const name of chunk) svgCache.set(`${prefix}:${name}`, null);
              return;
            }
            if (!res.ok) {
              await res.body?.cancel().catch(() => {});
              if (res.status !== 429) {
                for (const name of chunk) unexpectedFailures.add(`${prefix}:${name}`);
              }
              return;
            }
            const rawText = await readResponseTextLimited(res, MAX_BATCH_JSON_BYTES);
            if (rawText === null) {
              for (const name of chunk) unexpectedFailures.add(`${prefix}:${name}`);
              return;
            }
            const payload = JSON.parse(rawText) as IconifyJsonPayload;
            if (!payload || typeof payload !== "object") {
              for (const name of chunk) unexpectedFailures.add(`${prefix}:${name}`);
              return;
            }
            for (const name of chunk) {
              const entry = resolveIconifyEntry(payload, name);
              svgCache.set(
                `${prefix}:${name}`,
                entry ? buildSvgFromIconifyJson(entry, payload) : null,
              );
            }
          } catch (err) {
            if (isAbortError(err, signal)) return;
            for (const name of chunk) unexpectedFailures.add(`${prefix}:${name}`);
          }
        })(),
      );
    }
  }

  await Promise.all(tasks);
  for (const { raw, normalized } of pending) {
    result[raw] = svgCache.get(normalized) ?? null;
  }
  return { result, unexpectedFailures };
}

export async function fetchIconifyBatch(
  iconNames: readonly string[],
  signal?: AbortSignal,
): Promise<Record<string, string | null>> {
  const { result } = await fetchBatchInternal(iconNames, signal);
  return result;
}

async function fetchSingleIconifySvgFallback(
  parsed: ParsedIconifyName,
  signal?: AbortSignal,
): Promise<string | null> {
  const normalized = `${parsed.prefix}:${parsed.name}`;
  try {
    const res = await fetchIconifyWithFallback(
      `/${parsed.prefix}/${parsed.name}.svg?width=24&height=24`,
      signal,
    );
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      svgCache.set(normalized, null);
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const rawSvg = await readResponseTextLimited(res, MAX_SINGLE_SVG_BYTES);
    if (rawSvg === null) return null;
    const svg = sanitizeInlineSvg(rawSvg);
    svgCache.set(normalized, svg);
    return svg;
  } catch {
    return null;
  }
}

export async function fetchIconifySvg(
  iconName: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const parsed = parseIconifyName(iconName);
  if (!parsed) return null;
  const normalized = `${parsed.prefix}:${parsed.name}`;
  const { result, unexpectedFailures } = await fetchBatchInternal([normalized], signal);
  if (result[normalized]) return result[normalized];
  if (unexpectedFailures.has(normalized) && !signal?.aborted) {
    return fetchSingleIconifySvgFallback(parsed, signal);
  }
  return null;
}

export async function fetchIconifyIconPair(
  iconName: string,
  signal?: AbortSignal,
): Promise<IconifyIconPair | null> {
  const parsed = parseIconifyName(iconName);
  if (!parsed) return null;
  const normalized = `${parsed.prefix}:${parsed.name}`;
  const activeName = deriveActiveVariantName(normalized);
  const targets = activeName ? [normalized, activeName] : [normalized];
  const { result, unexpectedFailures } = await fetchBatchInternal(targets, signal);

  let icon = result[normalized] ?? null;
  let activeIcon = activeName ? (result[activeName] ?? null) : null;

  if (!signal?.aborted && unexpectedFailures.size > 0) {
    const activeParsed = activeName ? parseIconifyName(activeName) : null;
    const [fbIcon, fbActive] = await Promise.all([
      !icon && unexpectedFailures.has(normalized)
        ? fetchSingleIconifySvgFallback(parsed, signal)
        : Promise.resolve(icon),
      !activeIcon && activeName && activeParsed && unexpectedFailures.has(activeName)
        ? fetchSingleIconifySvgFallback(activeParsed, signal)
        : Promise.resolve(activeIcon),
    ]);
    icon = fbIcon;
    activeIcon = fbActive;
  }

  if (!icon) return null;
  return activeIcon ? { icon, activeIcon } : { icon };
}
