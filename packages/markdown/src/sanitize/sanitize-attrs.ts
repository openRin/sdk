import {
  decodeHtmlEntities,
  escapeAttrValue,
  GLOBAL_ALLOWED_ATTRS,
  IFRAME_ALLOWED_ATTRS,
  isSafeUri,
  SAFE_SRCDOC_SANDBOX_TOKENS,
  SVG_CAMELCASE_ATTRS,
  sanitizeIframeSrc,
  sanitizeInlineStyle,
  TAG_ALLOWED_ATTRS,
  VALID_IFRAME_LOADING,
  VALID_IFRAME_REFERRER_POLICIES,
} from "./sanitize-rules.ts";

function isAttrNameStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 58 // :
  );
}

function isAttrNameChar(code: number): boolean {
  return (
    isAttrNameStart(code) ||
    (code >= 48 && code <= 57) || // 0-9
    code === 45 || // -
    code === 46 // .
  );
}

export function sanitizeTagAttributes(
  tagName: string,
  rawAttrs: string,
  styleCache?: Map<string, string | null>,
  allowLiveBlocks = false,
  allowPositioning = false,
): string {
  const len = rawAttrs.length;
  if (len === 0) {
    return "";
  }

  const tagSpecific = TAG_ALLOWED_ATTRS[tagName];
  const result: string[] = [];
  let hasExternalTargetBlank = false;
  let hasRel = false;
  let i = 0;

  while (i < len) {
    while (i < len && rawAttrs.charCodeAt(i) <= 32) {
      i += 1;
    }
    if (i >= len) {
      break;
    }

    if (!isAttrNameStart(rawAttrs.charCodeAt(i))) {
      i += 1;
      continue;
    }

    const nameStart = i;
    i += 1;
    while (i < len && isAttrNameChar(rawAttrs.charCodeAt(i))) {
      i += 1;
    }
    const attrName = rawAttrs.slice(nameStart, i).toLowerCase();

    while (i < len && rawAttrs.charCodeAt(i) <= 32) {
      i += 1;
    }

    let hasVal = false;
    let rawVal = "";
    if (i < len && rawAttrs.charCodeAt(i) === 61) {
      hasVal = true;
      i += 1;
      while (i < len && rawAttrs.charCodeAt(i) <= 32) {
        i += 1;
      }
      if (i < len) {
        const quote = rawAttrs.charCodeAt(i);
        if (quote === 34 || quote === 39) {
          i += 1;
          const valStart = i;
          const closeIdx = rawAttrs.indexOf(quote === 34 ? '"' : "'", i);
          if (closeIdx === -1) {
            rawVal = rawAttrs.slice(valStart);
            i = len;
          } else {
            rawVal = rawAttrs.slice(valStart, closeIdx);
            i = closeIdx + 1;
          }
        } else {
          const valStart = i;
          while (i < len) {
            const c = rawAttrs.charCodeAt(i);
            if (c <= 32 || c === 34 || c === 39 || c === 61 || c === 60 || c === 62 || c === 96) {
              break;
            }
            i += 1;
          }
          rawVal = rawAttrs.slice(valStart, i);
        }
      }
    }

    if (attrName.startsWith("on") || attrName === "srcdoc" || attrName === "formaction") {
      continue;
    }

    if (
      !allowLiveBlocks &&
      (attrName === "data-rin-live" || attrName.startsWith("data-rin-live-"))
    ) {
      continue;
    }

    const isAllowed =
      GLOBAL_ALLOWED_ATTRS.has(attrName) ||
      Boolean(tagSpecific?.has(attrName)) ||
      attrName.startsWith("aria-") ||
      attrName.startsWith("data-");

    if (!isAllowed) {
      continue;
    }

    if (tagName === "input") {
      if (attrName === "type") {
        if (rawVal.toLowerCase() !== "checkbox") {
          return ' type="checkbox" disabled';
        }
        result.push('type="checkbox"');
        continue;
      }
      if (attrName === "checked" || attrName === "disabled") {
        result.push(attrName);
        continue;
      }
    }

    if (
      attrName === "href" ||
      attrName === "src" ||
      attrName === "poster" ||
      attrName === "xlink:href"
    ) {
      if (!isSafeUri(rawVal, tagName, attrName)) {
        continue;
      }
    }

    if (attrName === "style") {
      const safeStyle = sanitizeInlineStyle(rawVal, styleCache, allowPositioning);
      if (!safeStyle) {
        continue;
      }
      result.push(`style="${escapeAttrValue(safeStyle)}"`);
      continue;
    }

    if (tagName === "a" && attrName === "target" && rawVal === "_blank") {
      hasExternalTargetBlank = true;
    }
    if (tagName === "a" && attrName === "rel") {
      hasRel = true;
      const tokens = rawVal.split(/\s+/).filter(Boolean);
      if (!tokens.includes("noopener")) tokens.push("noopener");
      if (!tokens.includes("noreferrer")) tokens.push("noreferrer");
      result.push(`rel="${escapeAttrValue(tokens.join(" "))}"`);
      continue;
    }

    const emitName = SVG_CAMELCASE_ATTRS[attrName] ?? attrName;
    if (!hasVal) {
      result.push(emitName);
    } else {
      result.push(`${emitName}="${escapeAttrValue(decodeHtmlEntities(rawVal))}"`);
    }
  }

  if (tagName === "input") {
    if (!result.includes('type="checkbox"')) result.unshift('type="checkbox"');
    if (!result.includes("disabled")) result.push("disabled");
  }

  if (tagName === "a" && hasExternalTargetBlank && !hasRel) {
    result.push('rel="noopener noreferrer"');
  }

  return result.length > 0 ? ` ${result.join(" ")}` : "";
}

export function sanitizeIframeTag(rawAttrs: string): string {
  const attrRegex = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const parsed = new Map<string, string | null>();
  for (const match of rawAttrs.matchAll(attrRegex)) {
    const rawName = match[1];
    if (!rawName) continue;
    const attrName = rawName.toLowerCase();
    if (attrName.startsWith("on")) {
      continue;
    }
    const isAllowed =
      IFRAME_ALLOWED_ATTRS.has(attrName) ||
      attrName.startsWith("aria-") ||
      attrName.startsWith("data-");
    if (!isAllowed) {
      continue;
    }
    const rawVal =
      match[2] === undefined && match[3] === undefined && match[4] === undefined
        ? null
        : (match[2] ?? match[3] ?? match[4] ?? "");
    parsed.set(attrName, rawVal);
  }

  const rawSrc = parsed.get("src");
  const safeSrc = typeof rawSrc === "string" ? sanitizeIframeSrc(rawSrc) : null;
  const hasSrcdoc = parsed.has("srcdoc");
  if (!safeSrc && !hasSrcdoc) {
    return "";
  }

  const attrs: string[] = [];
  if (safeSrc) {
    attrs.push(`src="${escapeAttrValue(safeSrc)}"`);
  }
  if (hasSrcdoc) {
    const decodedSrcdoc = decodeHtmlEntities(parsed.get("srcdoc") ?? "");
    attrs.push(`srcdoc="${escapeAttrValue(decodedSrcdoc, true)}"`);
  }

  for (const [name, val] of parsed) {
    if (
      name === "src" ||
      name === "srcdoc" ||
      name === "sandbox" ||
      name === "loading" ||
      name === "referrerpolicy"
    ) {
      continue;
    }
    if (name === "style") {
      if (!val) continue;
      const safeStyle = sanitizeInlineStyle(val);
      if (safeStyle) attrs.push(`style="${escapeAttrValue(safeStyle)}"`);
      continue;
    }
    if (val === null) {
      attrs.push(name);
    } else {
      attrs.push(`${name}="${escapeAttrValue(val)}"`);
    }
  }

  if (hasSrcdoc) {
    if (parsed.has("sandbox")) {
      const rawSandbox = parsed.get("sandbox") ?? "";
      const keptTokens = Array.from(
        new Set(
          rawSandbox
            .trim()
            .toLowerCase()
            .split(/\s+/)
            .filter((token) => SAFE_SRCDOC_SANDBOX_TOKENS.has(token)),
        ),
      );
      attrs.push(`sandbox="${keptTokens.join(" ")}"`);
    } else {
      attrs.push('sandbox="allow-scripts"');
    }
  } else if (parsed.has("sandbox")) {
    const rawSandbox = parsed.get("sandbox");
    if (rawSandbox === null || rawSandbox === undefined) {
      attrs.push("sandbox");
    } else {
      attrs.push(`sandbox="${escapeAttrValue(rawSandbox)}"`);
    }
  }

  const rawLoading = parsed.get("loading")?.trim().toLowerCase() ?? "";
  const loading = VALID_IFRAME_LOADING.has(rawLoading) ? rawLoading : "lazy";
  attrs.push(`loading="${loading}"`);

  const rawRef = parsed.get("referrerpolicy")?.trim().toLowerCase() ?? "";
  if (VALID_IFRAME_REFERRER_POLICIES.has(rawRef)) {
    attrs.push(`referrerpolicy="${rawRef}"`);
  } else if (safeSrc) {
    attrs.push('referrerpolicy="strict-origin-when-cross-origin"');
  }

  return `<iframe ${attrs.join(" ")}></iframe>`;
}
