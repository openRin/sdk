function decodeBasicEntities(text: string): string {
  if (text.indexOf("&") === -1) {
    return text;
  }
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripTagBlocks(html: string, tag: string): string {
  const openToken = `<${tag}`;
  const closeToken = `</${tag}`;
  const lower = html.toLowerCase();
  if (lower.indexOf(openToken) === -1) {
    return html;
  }
  const out: string[] = [];
  let pos = 0;

  while (pos < html.length) {
    const openIdx = lower.indexOf(openToken, pos);
    if (openIdx === -1) {
      out.push(html.slice(pos));
      break;
    }
    const afterOpen = openIdx + openToken.length;
    const nextChar = afterOpen < lower.length ? lower.charCodeAt(afterOpen) : 62;
    const isBoundary =
      nextChar <= 32 || nextChar === 62 || nextChar === 47 || afterOpen === lower.length;
    if (!isBoundary) {
      out.push(html.slice(pos, afterOpen));
      pos = afterOpen;
      continue;
    }
    out.push(html.slice(pos, openIdx), " ");
    const closeIdx = lower.indexOf(closeToken, afterOpen);
    if (closeIdx === -1) {
      pos = html.length;
      break;
    }
    const closeGt = lower.indexOf(">", closeIdx + closeToken.length);
    pos = closeGt === -1 ? html.length : closeGt + 1;
  }

  return out.join("");
}

export function slugifyHeading(text: string): string {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized || "section";
}

export function extractPlainText(html: string): string {
  const withoutHiddenBlocks = stripTagBlocks(stripTagBlocks(html, "pre"), "style");
  const spacedBlocks = withoutHiddenBlocks
    .replace(/<\/(?:p|div|h[1-6]|li|tr|td|th|blockquote|pre|section|article)>/gi, " ")
    .replace(/<(?:br|hr)\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "");
  return decodeBasicEntities(spacedBlocks).replace(/\s+/g, " ").trim();
}

export { extractImagesFromMarkdown } from "./render/blocks.ts";
export { RENDER_VERSION } from "./types.ts";
