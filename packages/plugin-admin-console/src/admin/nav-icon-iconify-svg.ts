import { classifyNavIcon, MAX_NAV_ICON_LENGTH } from "@openrin/contracts";
import { sanitizeSvg } from "@openrin/markdown/browser";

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
const EXPLICIT_FILLED_QUERY_RE = /(?:^|[\s:-])(?:fill|filled|solid|bold)(?:$|[\s:-])/i;
const PH_VARIANT_SUFFIXES = ["-fill", "-bold", "-light", "-thin", "-duotone"] as const;
const HEROICONS_SOLID_SUFFIXES = ["-solid", "-16-solid", "-20-solid"] as const;

export interface ParsedIconifyName {
  readonly prefix: string;
  readonly name: string;
}

export interface IconifyIconData {
  readonly body: string;
  readonly width?: number;
  readonly height?: number;
  readonly left?: number;
  readonly top?: number;
}

export interface IconifyAliasData {
  readonly parent: string;
  readonly width?: number;
  readonly height?: number;
  readonly left?: number;
  readonly top?: number;
}

export interface IconifyJsonPayload {
  readonly prefix?: string;
  readonly width?: number;
  readonly height?: number;
  readonly icons?: Record<string, IconifyIconData>;
  readonly aliases?: Record<string, IconifyAliasData>;
}

export function parseIconifyName(raw: string): ParsedIconifyName | null {
  const match = ICON_NAME_RE.exec(raw.trim().toLowerCase());
  return match ? { prefix: match[1]!, name: match[2]! } : null;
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

function resolvePositiveDimension(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function isEmptySvgDocument(svg: string): boolean {
  return /^<svg\b[^>]*>\s*<\/svg>$/i.test(svg) || /^<svg\b[^>]*\/>$/i.test(svg);
}

export function sanitizeInlineSvg(raw: string): string | null {
  const cleaned = raw
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (
    !cleaned ||
    cleaned.length > MAX_NAV_ICON_LENGTH ||
    /<script\b/i.test(cleaned) ||
    /\bon[a-z]+\s*=/i.test(cleaned)
  ) {
    return null;
  }
  const sanitized = sanitizeSvg(cleaned).trim();
  if (!sanitized || sanitized.length > MAX_NAV_ICON_LENGTH || isEmptySvgDocument(sanitized)) {
    return null;
  }
  const classified = classifyNavIcon(sanitized);
  return classified?.kind === "svg" ? classified.svg : null;
}

export function buildSvgFromIconifyJson(
  iconData: IconifyIconData,
  defaults: { readonly width?: number; readonly height?: number } = {},
): string | null {
  if (typeof iconData.body !== "string") return null;
  const body = iconData.body
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (!body) return null;
  const left =
    typeof iconData.left === "number" && Number.isFinite(iconData.left) ? iconData.left : 0;
  const top = typeof iconData.top === "number" && Number.isFinite(iconData.top) ? iconData.top : 0;
  const w = resolvePositiveDimension(iconData.width, resolvePositiveDimension(defaults.width, 24));
  const h = resolvePositiveDimension(
    iconData.height,
    resolvePositiveDimension(defaults.height, 24),
  );
  return sanitizeInlineSvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="${left} ${top} ${w} ${h}">${body}</svg>`,
  );
}

export function resolveIconifyEntry(
  payload: IconifyJsonPayload,
  name: string,
  depth = 0,
): IconifyIconData | null {
  if (depth > 8) return null;
  const direct = payload.icons?.[name];
  if (direct && typeof direct.body === "string") return direct;
  const alias = payload.aliases?.[name];
  if (!alias || typeof alias.parent !== "string") return null;
  const parent = resolveIconifyEntry(payload, alias.parent, depth + 1);
  if (!parent) return null;
  return {
    ...parent,
    ...(alias.width !== undefined ? { width: alias.width } : {}),
    ...(alias.height !== undefined ? { height: alias.height } : {}),
    ...(alias.left !== undefined ? { left: alias.left } : {}),
    ...(alias.top !== undefined ? { top: alias.top } : {}),
  };
}
