import {
  decodeCssEscapes,
  decodeHtmlEntities,
  escapeAttrValue,
  sanitizeStyleBlockContent,
} from "./sanitize-rules.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

const DANGEROUS_SVG_CONTAINERS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
  "audio",
  "video",
  "form",
  "input",
  "textarea",
  "button",
  "noscript",
  "template",
  "base",
  "meta",
  "link",
]);

const ALLOWED_SVG_TAGS = new Map<string, string>(
  [
    "svg",
    "g",
    "defs",
    "symbol",
    "use",
    "switch",
    "a",
    "title",
    "desc",
    "metadata",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "text",
    "tspan",
    "textPath",
    "image",
    "style",
    "linearGradient",
    "radialGradient",
    "stop",
    "clipPath",
    "mask",
    "pattern",
    "marker",
    "filter",
    "feBlend",
    "feColorMatrix",
    "feComponentTransfer",
    "feFuncR",
    "feFuncG",
    "feFuncB",
    "feFuncA",
    "feComposite",
    "feConvolveMatrix",
    "feDiffuseLighting",
    "feDisplacementMap",
    "feDistantLight",
    "feDropShadow",
    "feFlood",
    "feGaussianBlur",
    "feMerge",
    "feMergeNode",
    "feMorphology",
    "feOffset",
    "fePointLight",
    "feSpecularLighting",
    "feSpotLight",
    "feTile",
    "feTurbulence",
    "animate",
    "animateTransform",
    "animateMotion",
    "mpath",
    "set",
  ].map((tag) => [tag.toLowerCase(), tag]),
);

const SMIL_ANIMATION_TAGS = new Set(["animate", "animatetransform", "animatemotion", "set"]);

const LOCAL_HREF_ONLY_TAGS = new Set([
  "use",
  "mpath",
  "lineargradient",
  "radialgradient",
  "pattern",
  "textpath",
  "filter",
]);

const PAINT_REF_ATTRS = new Set([
  "fill",
  "stroke",
  "clip-path",
  "mask",
  "filter",
  "marker-start",
  "marker-mid",
  "marker-end",
]);

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=]+$/i;
const SAFE_URL_FUNC_RE = /url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi;
const DANGEROUS_VALUE_RE = /(?:javascript|vbscript|data)\s*:|url\s*\(\s*['"]?\s*(?!#)/i;
const SAFE_SVG_STYLE_PROP_RE =
  /^(?:--[a-z0-9_-]+|background|background-color|fill|fill-opacity|fill-rule|stroke|stroke-[a-z-]+|stop-color|stop-opacity|opacity|color|transform|transform-origin|transform-box|animation|animation-[a-z-]+|transition|transition-[a-z-]+|filter|clip-path|mask|mix-blend-mode|isolation|visibility|display|width|height|font|font-[a-z-]+|text-[a-z-]+|paint-order|vector-effect|dominant-baseline|alignment-baseline|shape-rendering|color-interpolation|color-interpolation-filters)$/i;

const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const TAG_TOKEN_RE =
  /<!--[\s\S]*?(?:-->|$)|<!DOCTYPE\b[^[>]*(?:\[[\s\S]*?\][^>]*)?>|<!ENTITY\b[^>]*>|<\?[\s\S]*?\?>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;

function isLocalFragmentUrl(val: string): boolean {
  const trimmed = val.trim();
  return /^#[a-zA-Z0-9_.:-]+$/.test(trimmed);
}

function stripExternalCssUrls(css: string): string {
  const replaced = css.replace(SAFE_URL_FUNC_RE, (_m, _q: string, target: string) => {
    const clean = target.trim();
    return isLocalFragmentUrl(clean) ? `url(${clean})` : "none";
  });
  if (!/url\s*\(/i.test(replaced)) return replaced;
  return replaced.replace(/url\s*\([^)]*(?:\)|$)/gi, (match) => {
    const inner = match
      .replace(/^url\s*\(\s*['"]?/i, "")
      .replace(/['"]?\s*\)?$/, "")
      .trim();
    return isLocalFragmentUrl(inner) ? `url(${inner})` : "none";
  });
}

function sanitizeSvgStyleBlock(rawCss: string): string {
  const preCleaned = sanitizeStyleBlockContent(rawCss);
  if (!preCleaned) return "";
  const decoded = decodeCssEscapes(preCleaned);
  if (/</.test(decoded)) return "";
  const cleaned = sanitizeStyleBlockContent(decoded);
  if (!cleaned) return "";
  return stripExternalCssUrls(cleaned);
}

function sanitizeSvgInlineStyle(rawStyle: string): string | null {
  const decoded = decodeCssEscapes(
    decodeHtmlEntities(rawStyle).replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ""),
  );
  if (
    /(?:expression\s*\(|@import\b|(?:javascript|vbscript|data)\s*:|behavior\s*:|-moz-binding\b)/i.test(
      decoded,
    )
  ) {
    return null;
  }
  const kept: string[] = [];
  for (const decl of decoded.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim();
    const rawVal = decl.slice(colon + 1).trim();
    if (!prop || !rawVal || /[<>]/.test(rawVal)) continue;
    if (!SAFE_SVG_STYLE_PROP_RE.test(prop)) continue;
    const safeVal = stripExternalCssUrls(rawVal);
    if (safeVal) kept.push(`${prop.toLowerCase()}: ${safeVal}`);
  }
  return kept.length > 0 ? kept.join("; ") : null;
}

function isSafeSvgHref(tagLower: string, rawVal: string): boolean {
  const decoded = decodeHtmlEntities(rawVal);
  let compact = "";
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code > 32 && code !== 127) compact += decoded[i];
  }
  if (!compact) return false;
  if (LOCAL_HREF_ONLY_TAGS.has(tagLower)) return isLocalFragmentUrl(compact);
  if (tagLower === "image") {
    return isLocalFragmentUrl(compact) || SAFE_DATA_IMAGE_RE.test(compact);
  }
  if (tagLower === "a") {
    return isLocalFragmentUrl(compact) || /^https?:\/\//i.test(compact);
  }
  return isLocalFragmentUrl(compact);
}

function parseAttributes(
  rawAttrs: string,
): Array<{ name: string; value: string; hasValue: boolean }> {
  const out: Array<{ name: string; value: string; hasValue: boolean }> = [];
  ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null = ATTR_RE.exec(rawAttrs);
  while (m !== null) {
    const name = m[1]!;
    const hasValue = m[2] !== undefined || m[3] !== undefined || m[4] !== undefined;
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    out.push({ name, value, hasValue });
    m = ATTR_RE.exec(rawAttrs);
  }
  return out;
}

function isUnsafeSmilAnimation(attrs: ReadonlyArray<{ name: string; value: string }>): boolean {
  for (const { name, value } of attrs) {
    const lower = name.toLowerCase();
    if (lower === "attributename") {
      const target = decodeHtmlEntities(value).trim().toLowerCase();
      if (
        !target ||
        target === "href" ||
        target === "xlink:href" ||
        target === "src" ||
        target === "formaction" ||
        target === "style" ||
        target.startsWith("on")
      ) {
        return true;
      }
    } else if (
      (lower === "from" || lower === "to" || lower === "by" || lower === "values") &&
      DANGEROUS_VALUE_RE.test(decodeCssEscapes(decodeHtmlEntities(value)))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * XML-preserving SVG sanitizer for standalone `image/svg+xml` uploads.
 * Keeps colors, gradients, filters, `<style>` blocks, `@keyframes`, and SMIL
 * animations while stripping scripts, `foreignObject`, event handlers, XXE
 * declarations, external resource URLs, and dangerous animation targets.
 */
export function sanitizeSvg(rawSvg: string): string {
  if (!rawSvg) return "";

  const out: string[] = [];
  let lastIndex = 0;
  let skipTag: string | null = null;
  let skipDepth = 0;
  let inStyle = false;
  let styleBuf = "";
  let rootSvgSeen = false;
  let svgDepth = 0;

  TAG_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = TAG_TOKEN_RE.exec(rawSvg);
  while (match !== null) {
    const textChunk = rawSvg.slice(lastIndex, match.index);
    if (textChunk) {
      if (skipTag) {
        // drop text inside dangerous container
      } else if (inStyle) {
        styleBuf += textChunk;
      } else if (svgDepth > 0) {
        out.push(textChunk);
      }
    }
    lastIndex = TAG_TOKEN_RE.lastIndex;

    const full = match[0]!;
    if (full.startsWith("<!--") || full.startsWith("<!") || full.startsWith("<?")) {
      match = TAG_TOKEN_RE.exec(rawSvg);
      continue;
    }

    const closeName = match[1]?.toLowerCase();
    if (closeName) {
      if (skipTag) {
        if (closeName === skipTag) {
          skipDepth -= 1;
          if (skipDepth <= 0) skipTag = null;
        }
      } else if (inStyle && closeName === "style") {
        const safeCss = sanitizeSvgStyleBlock(styleBuf);
        if (safeCss) out.push(safeCss);
        out.push("</style>");
        inStyle = false;
        styleBuf = "";
      } else if (svgDepth > 0) {
        const canonical = ALLOWED_SVG_TAGS.get(closeName);
        if (canonical) {
          out.push(`</${canonical}>`);
          if (closeName === "svg") svgDepth -= 1;
        }
      }
      match = TAG_TOKEN_RE.exec(rawSvg);
      continue;
    }

    const openName = match[2]!;
    const openLower = openName.toLowerCase();
    const rawAttrSeg = match[3] ?? "";
    const trimmedAttrSeg = rawAttrSeg.trimEnd();
    const selfClosing = trimmedAttrSeg.endsWith("/");
    const rawAttrs = selfClosing ? trimmedAttrSeg.slice(0, -1) : rawAttrSeg;

    if (skipTag) {
      if (openLower === skipTag && !selfClosing) skipDepth += 1;
      match = TAG_TOKEN_RE.exec(rawSvg);
      continue;
    }

    if (svgDepth === 0 && (openLower !== "svg" || rootSvgSeen)) {
      match = TAG_TOKEN_RE.exec(rawSvg);
      continue;
    }

    if (DANGEROUS_SVG_CONTAINERS.has(openLower)) {
      if (!selfClosing) {
        skipTag = openLower;
        skipDepth = 1;
      }
      match = TAG_TOKEN_RE.exec(rawSvg);
      continue;
    }

    const canonical = ALLOWED_SVG_TAGS.get(openLower);
    if (!canonical) {
      match = TAG_TOKEN_RE.exec(rawSvg);
      continue;
    }

    const parsedAttrs = parseAttributes(rawAttrs);
    if (SMIL_ANIMATION_TAGS.has(openLower) && isUnsafeSmilAnimation(parsedAttrs)) {
      match = TAG_TOKEN_RE.exec(rawSvg);
      continue;
    }

    const safeAttrs: string[] = [];
    let hasXmlns = false;
    for (const attr of parsedAttrs) {
      const attrLower = attr.name.toLowerCase();
      if (attrLower.startsWith("on") || attrLower === "srcdoc" || attrLower === "formaction") {
        continue;
      }
      if (openLower === "svg" && attrLower === "xmlns") {
        hasXmlns = true;
        safeAttrs.push(`xmlns="${SVG_NS}"`);
        continue;
      }
      if (attrLower === "href" || attrLower === "xlink:href") {
        if (!isSafeSvgHref(openLower, attr.value)) continue;
        safeAttrs.push(`${attr.name}="${escapeAttrValue(attr.value, true)}"`);
        continue;
      }
      if (attrLower === "style") {
        const safeStyle = sanitizeSvgInlineStyle(attr.value);
        if (safeStyle) safeAttrs.push(`style="${escapeAttrValue(safeStyle, true)}"`);
        continue;
      }
      if (PAINT_REF_ATTRS.has(attrLower)) {
        const safePaint = stripExternalCssUrls(decodeCssEscapes(decodeHtmlEntities(attr.value)));
        safeAttrs.push(`${attr.name}="${escapeAttrValue(safePaint, true)}"`);
        continue;
      }
      if (openLower === "style" && attrLower !== "type" && attrLower !== "media") {
        continue;
      }
      safeAttrs.push(
        attr.hasValue ? `${attr.name}="${escapeAttrValue(attr.value, true)}"` : attr.name,
      );
    }

    if (openLower === "svg") {
      if (!rootSvgSeen) {
        rootSvgSeen = true;
        if (!hasXmlns) safeAttrs.unshift(`xmlns="${SVG_NS}"`);
      }
      if (!selfClosing) svgDepth += 1;
    }

    const attrStr = safeAttrs.length > 0 ? ` ${safeAttrs.join(" ")}` : "";
    if (openLower === "style" && !selfClosing) {
      out.push(`<style${attrStr}>`);
      inStyle = true;
      styleBuf = "";
    } else {
      out.push(`<${canonical}${attrStr}${selfClosing ? "/>" : ">"}`);
    }

    match = TAG_TOKEN_RE.exec(rawSvg);
  }

  const tail = rawSvg.slice(lastIndex);
  if (inStyle) {
    const safeCss = sanitizeSvgStyleBlock(styleBuf + tail);
    if (safeCss) out.push(safeCss);
    out.push("</style>");
  } else if (tail && !skipTag && svgDepth > 0) {
    out.push(tail);
  }
  return out.join("").trim();
}
