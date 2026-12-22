import { sanitizeIframeTag, sanitizeTagAttributes } from "./sanitize-attrs.ts";
import {
  ALLOWED_TAGS,
  DANGEROUS_CONTAINER_TAG_SET,
  type SanitizeHtmlOptions,
  sanitizeStyleBlockContent,
  sanitizeStyleTagAttrs,
  VOID_TAGS,
} from "./sanitize-rules.ts";

function isTagNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return (
    isTagNameStart(code) ||
    (code >= 48 && code <= 57) || // 0-9
    code === 58 || // :
    code === 45 // -
  );
}

function findClosingTagSpan(
  html: string,
  fromIndex: number,
  tagName: string,
): { contentEnd: number; closeEnd: number } | null {
  const len = html.length;
  const tagLen = tagName.length;
  let searchFrom = fromIndex;

  while (searchFrom < len) {
    const closeStart = html.indexOf("</", searchFrom);
    if (closeStart === -1) {
      return null;
    }
    const nameStart = closeStart + 2;
    if (
      nameStart + tagLen <= len &&
      html.slice(nameStart, nameStart + tagLen).toLowerCase() === tagName
    ) {
      let i = nameStart + tagLen;
      while (i < len && html.charCodeAt(i) <= 32) {
        i += 1;
      }
      if (i < len && html.charCodeAt(i) === 62) {
        return { contentEnd: closeStart, closeEnd: i + 1 };
      }
    }
    searchFrom = closeStart + 2;
  }

  return null;
}

function findClosingTagEnd(html: string, fromIndex: number, tagName: string): number {
  return findClosingTagSpan(html, fromIndex, tagName)?.closeEnd ?? -1;
}

/**
 * Pure zero-DOM HTML/SVG allowlist sanitizer safe for Cloudflare Workers.
 * Uses a single-pass O(n) linear scanner to avoid regex backtracking and
 * multi-pass allocation overhead on large Shiki/KaTeX/Mermaid documents.
 */
export function sanitizeRenderedHtml(html: string, options?: SanitizeHtmlOptions): string {
  if (!html) {
    return "";
  }

  const allowStyleBlocks = Boolean(options?.allowStyleBlocks);
  const allowLiveBlocks = Boolean(options?.allowLiveBlocks ?? options?.allowStyleBlocks);
  const len = html.length;
  const out: string[] = [];
  const styleCache = new Map<string, string | null>();
  let pos = 0;

  while (pos < len) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      out.push(html.slice(pos));
      break;
    }

    if (lt > pos) {
      out.push(html.slice(pos, lt));
    }

    // HTML comment: <!-- ... -->
    if (html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4);
      if (commentEnd === -1) {
        pos = len;
        break;
      }
      pos = commentEnd + 3;
      continue;
    }

    let idx = lt + 1;
    let isClosing = false;
    if (idx < len && html.charCodeAt(idx) === 47) {
      isClosing = true;
      idx += 1;
    }

    if (idx >= len || !isTagNameStart(html.charCodeAt(idx))) {
      out.push("<");
      pos = lt + 1;
      continue;
    }

    const nameStart = idx;
    idx += 1;
    while (idx < len && isTagNameChar(html.charCodeAt(idx))) {
      idx += 1;
    }
    const tagName = html.slice(nameStart, idx).toLowerCase();

    if (idx >= len) {
      out.push(html.slice(lt));
      break;
    }

    const afterName = html.charCodeAt(idx);
    if (afterName > 32 && afterName !== 62 && afterName !== 47) {
      out.push("<");
      pos = lt + 1;
      continue;
    }

    const attrStart = idx;
    let quote = 0;
    let gt = -1;
    for (let i = idx; i < len; i += 1) {
      const c = html.charCodeAt(i);
      if (quote !== 0) {
        if (c === quote) {
          quote = 0;
        }
      } else if (c === 34 || c === 39) {
        quote = c;
      } else if (c === 62) {
        gt = i;
        break;
      }
    }

    if (gt === -1) {
      out.push("<");
      pos = lt + 1;
      continue;
    }

    let attrEnd = gt;
    let selfClosing = false;
    if (attrEnd > attrStart && html.charCodeAt(attrEnd - 1) === 47) {
      selfClosing = true;
      attrEnd -= 1;
    }

    pos = gt + 1;

    if (tagName === "style" && allowStyleBlocks) {
      if (isClosing || selfClosing) {
        continue;
      }
      const rawAttrs = html.slice(attrStart, attrEnd);
      const span = findClosingTagSpan(html, pos, "style");
      const rawCss = span ? html.slice(pos, span.contentEnd) : html.slice(pos);
      pos = span ? span.closeEnd : len;
      const safeCss = sanitizeStyleBlockContent(rawCss);
      if (safeCss) {
        out.push(`<style${sanitizeStyleTagAttrs(rawAttrs)}>${safeCss}</style>`);
      }
      continue;
    }

    if (DANGEROUS_CONTAINER_TAG_SET.has(tagName)) {
      if (!isClosing && !selfClosing) {
        const closeEnd = findClosingTagEnd(html, pos, tagName);
        if (closeEnd !== -1) {
          pos = closeEnd;
        }
      }
      continue;
    }

    if (tagName === "iframe") {
      if (isClosing) {
        continue;
      }
      const rawAttrs = html.slice(attrStart, attrEnd);
      if (!selfClosing) {
        const closeEnd = findClosingTagEnd(html, pos, "iframe");
        if (closeEnd !== -1) {
          pos = closeEnd;
        }
      }
      const sanitizedIframe = sanitizeIframeTag(rawAttrs);
      if (sanitizedIframe) {
        out.push(sanitizedIframe);
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tagName)) {
      continue;
    }

    if (isClosing) {
      if (!VOID_TAGS.has(tagName)) {
        out.push(`</${tagName}>`);
      }
      continue;
    }

    const rawAttrs = html.slice(attrStart, attrEnd);
    const attrs = sanitizeTagAttributes(
      tagName,
      rawAttrs,
      styleCache,
      allowLiveBlocks,
      allowStyleBlocks,
    );
    const closing = selfClosing && !VOID_TAGS.has(tagName) ? " />" : ">";
    out.push(`<${tagName}${attrs}${closing}`);
  }

  return out.join("").trim();
}
