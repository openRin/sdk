import { classifyNavIcon, MAX_NAV_ICON_LENGTH } from "@openrin/contracts";

export const ICONIFY_API_BASE = "https://api.iconify.design";
export const DEFAULT_ICONIFY_PREFIXES = ["ri", "mingcute", "ph"] as const;

export const DEFAULT_SUGGESTED_ICONS: readonly string[] = [
  "ri:home-4-line",
  "ri:archive-line",
  "ri:price-tag-3-line",
  "ri:sparkling-2-line",
  "ri:team-line",
  "ri:search-line",
  "ri:rss-line",
  "ri:compass-3-line",
  "ri:book-open-line",
  "ri:mail-line",
  "ri:github-line",
  "ri:global-line",
  "ri:user-3-line",
  "ri:folder-3-line",
  "ri:chat-3-line",
  "ri:camera-line",
  "ri:music-2-line",
  "ri:links-line",
];

const ICON_NAME_RE = /^([a-z0-9-]+):([a-z0-9-]+)$/;
const PREFIX_QUERY_RE = /^([a-z0-9-]+):(.*)$/i;
const EXPLICIT_FILLED_QUERY_RE = /(?:^|[\s:-])(?:fill|filled|solid|bold)(?:$|[\s:-])/i;
const PH_VARIANT_SUFFIXES = ["-fill", "-bold", "-light", "-thin", "-duotone"] as const;
const HEROICONS_SOLID_SUFFIXES = ["-solid", "-16-solid", "-20-solid"] as const;

export interface ParsedIconifyName {
  readonly prefix: string;
  readonly name: string;
}

export interface IconifyIconPair {
  readonly icon: string;
  readonly activeIcon?: string;
}

export function parseIconifyName(raw: string): ParsedIconifyName | null {
  const match = ICON_NAME_RE.exec(raw.trim().toLowerCase());
  return match ? { prefix: match[1]!, name: match[2]! } : null;
}

export function getIconifyPreviewUrl(iconName: string, color = "#71717a"): string {
  const parsed = parseIconifyName(iconName);
  if (!parsed) return "";
  return `${ICONIFY_API_BASE}/${parsed.prefix}/${parsed.name}.svg?width=20&height=20&color=${encodeURIComponent(color)}`;
}

export function deriveActiveVariantName(iconName: string): string | null {
  const parsed = parseIconifyName(iconName);
  if (!parsed) return null;
  const { prefix, name } = parsed;

  switch (prefix) {
    case "ri":
    case "mingcute":
      return name.endsWith("-line") && name.length > 5
        ? `${prefix}:${name.slice(0, -5)}-fill`
        : null;
    case "ph":
      return PH_VARIANT_SUFFIXES.some((s) => name.endsWith(s)) ? null : `ph:${name}-fill`;
    case "tabler":
      return name.endsWith("-filled") ? null : `tabler:${name}-filled`;
    case "heroicons":
      return HEROICONS_SOLID_SUFFIXES.some((s) => name.endsWith(s))
        ? null
        : `heroicons:${name}-solid`;
    case "solar":
      if (name.endsWith("-linear") && name.length > 7) return `solar:${name.slice(0, -7)}-bold`;
      if (name.endsWith("-outline") && name.length > 8) return `solar:${name.slice(0, -8)}-bold`;
      return null;
    case "material-symbols":
      return name.endsWith("-outline") && name.length > 8
        ? `material-symbols:${name.slice(0, -8)}`
        : null;
    default:
      return null;
  }
}

export function dedupeIconifyResults(icons: readonly string[], query: string): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const item of icons) {
    const normalized = item.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(normalized);
  }
  if (EXPLICIT_FILLED_QUERY_RE.test(query)) return unique;

  const redundantActive = new Set<string>();
  for (const icon of unique) {
    const active = deriveActiveVariantName(icon);
    if (active) redundantActive.add(active);
  }
  return unique.filter((icon) => !redundantActive.has(icon));
}

export async function searchIconifyIcons(query: string, signal?: AbortSignal): Promise<string[]> {
  const trimmed = query.trim();
  if (!trimmed) return [...DEFAULT_SUGGESTED_ICONS];

  const exactParsed = parseIconifyName(trimmed);
  const exactName = exactParsed ? `${exactParsed.prefix}:${exactParsed.name}` : null;
  const prefixMatch = PREFIX_QUERY_RE.exec(trimmed);

  let url: string;
  if (prefixMatch) {
    const prefix = prefixMatch[1]!.toLowerCase();
    const rest = prefixMatch[2]!.trim().toLowerCase();
    if (!rest) return [];
    url = `${ICONIFY_API_BASE}/search?query=${encodeURIComponent(rest)}&prefix=${encodeURIComponent(prefix)}&limit=36`;
  } else {
    url = `${ICONIFY_API_BASE}/search?query=${encodeURIComponent(trimmed)}&prefixes=${DEFAULT_ICONIFY_PREFIXES.join(",")}&limit=36`;
  }

  const res = await fetch(url, { signal });
  if (!res.ok) {
    if (exactName) return [exactName];
    throw new Error(`Iconify search failed with status ${res.status}`);
  }

  const payload = (await res.json()) as { icons?: unknown };
  const rawIcons = Array.isArray(payload.icons)
    ? payload.icons.filter((item): item is string => typeof item === "string")
    : [];

  if (exactName && !rawIcons.some((item) => item.toLowerCase() === exactName)) {
    rawIcons.unshift(exactName);
  }
  return dedupeIconifyResults(rawIcons, trimmed);
}

export async function fetchIconifySvg(
  iconName: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const parsed = parseIconifyName(iconName);
  if (!parsed) return null;

  try {
    const res = await fetch(
      `${ICONIFY_API_BASE}/${parsed.prefix}/${parsed.name}.svg?width=24&height=24`,
      { signal },
    );
    if (!res.ok) return null;
    const cleaned = (await res.text())
      .replace(/<\?xml[\s\S]*?\?>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .trim();
    if (cleaned.length > MAX_NAV_ICON_LENGTH) return null;
    const classified = classifyNavIcon(cleaned);
    return classified?.kind === "svg" ? classified.svg : null;
  } catch {
    return null;
  }
}

export async function fetchIconifyIconPair(
  iconName: string,
  signal?: AbortSignal,
): Promise<IconifyIconPair | null> {
  const activeName = deriveActiveVariantName(iconName);
  const [icon, activeIcon] = await Promise.all([
    fetchIconifySvg(iconName, signal),
    activeName ? fetchIconifySvg(activeName, signal) : Promise.resolve(null),
  ]);
  if (!icon) return null;
  return activeIcon ? { icon, activeIcon } : { icon };
}
