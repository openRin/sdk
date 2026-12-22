export type { SanitizeHtmlOptions } from "../types.ts";
export * from "./sanitize-allowlists.ts";

export const IFRAME_ALLOWED_ATTRS = new Set([
  "src",
  "srcdoc",
  "title",
  "width",
  "height",
  "allow",
  "allowfullscreen",
  "frameborder",
  "scrolling",
  "loading",
  "referrerpolicy",
  "sandbox",
  "id",
  "name",
  "class",
  "style",
]);

export const VALID_IFRAME_REFERRER_POLICIES = new Set([
  "no-referrer",
  "no-referrer-when-downgrade",
  "origin",
  "origin-when-cross-origin",
  "same-origin",
  "strict-origin",
  "strict-origin-when-cross-origin",
  "unsafe-url",
]);

export const VALID_IFRAME_LOADING = new Set(["lazy", "eager"]);

export const SAFE_SRCDOC_SANDBOX_TOKENS = new Set([
  "allow-scripts",
  "allow-forms",
  "allow-popups",
  "allow-modals",
  "allow-downloads",
  "allow-pointer-lock",
  "allow-presentation",
]);

export const SVG_CAMELCASE_ATTRS: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  gradientunits: "gradientUnits",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  markerunits: "markerUnits",
  refx: "refX",
  refy: "refY",
};

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=]+$/i;
const SAFE_INLINE_POSITION_VALUES = new Set(["static", "relative"]);
const TRUSTED_INLINE_POSITION_VALUES = new Set(["static", "relative", "absolute", "sticky"]);
const SAFE_CSS_PROP_RE =
  /^(?:--[a-z0-9_-]+|color|background|background-color|font-family|font-style|font-weight|font-size|line-height|letter-spacing|white-space|text-transform|text-decoration|text-align|text-overflow|text-indent|word-break|overflow-wrap|width|height|min-width|max-width|min-height|max-height|margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left))?|border(?:-(?:top|right|bottom|left))?(?:-(?:width|style|color))?|border-radius|border-(?:top|bottom)-(?:left|right)-radius|border-collapse|box-shadow|box-sizing|display|align-items|align-self|justify-content|justify-self|place-items|gap|row-gap|column-gap|flex|flex-direction|flex-wrap|flex-shrink|flex-grow|flex-basis|order|grid-template-columns|grid-template-rows|grid-column|grid-row|list-style|top|right|bottom|left|vertical-align|opacity|visibility|fill|stroke|stroke-width|transform|cursor|user-select|pointer-events|overflow|overflow-x|overflow-y|transition|outline|object-fit|aspect-ratio)$/i;
const DANGEROUS_INLINE_CSS_RE =
  /(?:url\s*\(|expression\s*\(|@import\b|(?:javascript|vbscript)\s*:|-moz-binding\b|behavior\b)/i;
const DANGEROUS_STYLE_BLOCK_RE =
  /(?:@import\b|expression\s*\(|(?:javascript|vbscript)\s*:|-moz-binding\b|behavior\s*:|url\s*\(\s*['"]?\s*(?:javascript|vbscript|data)\s*:|<\/\s*style)/i;

export function decodeCssEscapes(css: string): string {
  if (!css.includes("\\")) return css;
  return css
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/\\([^\n\r\f])/g, "$1");
}

export function decodeHtmlEntities(value: string): string {
  if (value.indexOf("&") === -1) {
    return value;
  }
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (full, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    })
    .replace(/&#([0-9]+);?/g, (full, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

export function isSafeUri(rawValue: string, tagName: string, attrName: string): boolean {
  const decoded = decodeHtmlEntities(rawValue).trim();
  let compact = "";
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code > 32 && code !== 127) {
      compact += decoded[i];
    }
  }
  const lower = compact.toLowerCase();
  if (!lower) return false;
  if (tagName === "use") return lower.startsWith("#");
  if (
    lower.startsWith("#") ||
    lower.startsWith("/") ||
    lower.startsWith("./") ||
    lower.startsWith("../")
  ) {
    return !lower.startsWith("//");
  }
  if (tagName === "img" && attrName === "src" && SAFE_DATA_IMAGE_RE.test(compact)) {
    return true;
  }
  const colonIdx = lower.indexOf(":");
  if (colonIdx === -1) return true;
  const scheme = lower.slice(0, colonIdx);
  if (attrName === "src") {
    return scheme === "http" || scheme === "https";
  }
  return scheme === "http" || scheme === "https" || scheme === "mailto" || scheme === "tel";
}

export function sanitizeInlineStyle(
  rawStyle: string,
  styleCache?: Map<string, string | null>,
  allowPositioning = false,
): string | null {
  if (styleCache) {
    const cached = styleCache.get(rawStyle);
    if (cached !== undefined) return cached;
  }
  const decoded = decodeHtmlEntities(rawStyle).replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
  if (
    DANGEROUS_INLINE_CSS_RE.test(decoded) ||
    DANGEROUS_INLINE_CSS_RE.test(decodeCssEscapes(decoded))
  ) {
    if (styleCache && styleCache.size < 512) styleCache.set(rawStyle, null);
    return null;
  }
  const allowedPositions = allowPositioning
    ? TRUSTED_INLINE_POSITION_VALUES
    : SAFE_INLINE_POSITION_VALUES;
  const kept: string[] = [];
  for (const decl of decoded.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim();
    const val = decl.slice(colon + 1).trim();
    if (!prop || !val) continue;
    const lowerProp = prop.toLowerCase();
    if (lowerProp === "position") {
      const normalizedVal = val.toLowerCase();
      if (allowedPositions.has(normalizedVal)) {
        kept.push(`position: ${normalizedVal}`);
      }
      continue;
    }
    if (SAFE_CSS_PROP_RE.test(prop) && !/[<>]/.test(val)) {
      kept.push(`${lowerProp}: ${val}`);
    }
  }
  const result = kept.length > 0 ? kept.join("; ") : null;
  if (styleCache && styleCache.size < 512) styleCache.set(rawStyle, result);
  return result;
}

export function sanitizeIframeSrc(rawValue: string): string | null {
  const decoded = decodeHtmlEntities(rawValue).trim();
  if (!decoded) return null;
  let compact = "";
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code <= 31 || code === 127) return null;
    if (code > 32) compact += decoded[i];
  }
  if (!compact) return null;
  if (compact.startsWith("//")) {
    try {
      const url = new URL(`https:${decoded}`);
      return url.protocol === "https:" && url.hostname.length > 0 ? url.toString() : null;
    } catch {
      return null;
    }
  }
  if (compact.startsWith("/") || compact.startsWith("./") || compact.startsWith("../")) {
    return decoded;
  }
  try {
    const url = new URL(decoded);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.length > 0
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

export function escapeAttrValue(value: string, escapeGt = false): string {
  if (
    value.indexOf("&") === -1 &&
    value.indexOf('"') === -1 &&
    value.indexOf("<") === -1 &&
    (!escapeGt || value.indexOf(">") === -1)
  ) {
    return value;
  }
  let out = value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  if (escapeGt) out = out.replace(/>/g, "&gt;");
  return out;
}

export function sanitizeStyleBlockContent(rawCss: string): string {
  if (!rawCss) return "";
  let out = rawCss.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "").replace(/<!--|-->/g, "");
  while (/<\/\s*style/i.test(out)) {
    out = out.replace(/<\/\s*style/gi, "");
  }
  out = out
    .replace(/@import\b[^;\n]*(?:;|$)/gi, "")
    .replace(/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data)\s*:[^)]*\)?/gi, "")
    .replace(/expression\s*\([^)]*\)?/gi, "")
    .replace(/expression\s*\(/gi, "")
    .replace(/\b(?:javascript|vbscript)\s*:/gi, "")
    .replace(/\bbehavior\s*:[^;}\n]*;?/gi, "")
    .replace(/-moz-binding\s*:[^;}\n]*;?/gi, "");

  if (DANGEROUS_STYLE_BLOCK_RE.test(out) || DANGEROUS_STYLE_BLOCK_RE.test(decodeCssEscapes(out))) {
    return "";
  }
  return out.trim();
}

export function sanitizeStyleTagAttrs(rawAttrs: string): string {
  if (!rawAttrs) return "";
  const match = rawAttrs.match(/\bmedia\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
  const val = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
  if (!val || /[<>]/.test(val)) return "";
  return ` media="${escapeAttrValue(val)}"`;
}
