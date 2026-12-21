export interface ProseEmbedRef {
  readonly type: string;
  readonly key: string;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const STANDALONE_EMBED_RE =
  /^ {0,3}\[\[([a-z][a-z0-9-]{0,31}):([a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159})\]\]\s*$/;
const EMBED_TYPE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const EMBED_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/;
const EMBED_SLOT_RE = /<div data-rin-embed-slot="RIN_EMBED_SLOT_(\d+)"><\/div>/g;
const EMBED_DIV_RE = /<div\b([^>]*)>\s*<\/div>/gi;
const ATTR_TYPE_RE = /\bdata-rin-embed\s*=\s*"([^"]+)"/i;
const ATTR_KEY_RE = /\bdata-rin-embed-key\s*=\s*"([^"]+)"/i;

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function unescapeAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function isFenceClosingLine(line: string, fenceChar: string, fenceLen: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fenceLen) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fenceChar) return false;
  }
  return true;
}

function parseEmbedDivAttrs(attrs: string): ProseEmbedRef | null {
  const typeMatch = ATTR_TYPE_RE.exec(attrs);
  const keyMatch = ATTR_KEY_RE.exec(attrs);
  if (!typeMatch?.[1] || !keyMatch?.[1]) return null;
  const type = unescapeAttr(typeMatch[1]).trim().toLowerCase();
  const key = unescapeAttr(keyMatch[1]).trim();
  if (!EMBED_TYPE_RE.test(type) || !EMBED_KEY_RE.test(key)) return null;
  return { type, key };
}

export function extractProseEmbeds(markdown: string): ProseEmbedRef[] {
  if (!markdown?.includes("[[")) return [];
  const lines = markdown.split(/\r?\n/);
  const embeds: ProseEmbedRef[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && isFenceClosingLine(line, fenceChar, fenceLen)) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    const match = STANDALONE_EMBED_RE.exec(line);
    if (match?.[1] && match[2]) {
      embeds.push({ type: match[1], key: match[2] });
    }
  }
  return embeds;
}

export function preprocessProseEmbeds(markdown: string): {
  source: string;
  embeds: ProseEmbedRef[];
} {
  if (!markdown?.includes("[[")) {
    return { source: markdown || "", embeds: [] };
  }
  const lines = markdown.split(/\r?\n/);
  const embeds: ProseEmbedRef[] = [];
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && isFenceClosingLine(line, fenceChar, fenceLen)) {
        inFence = false;
      }
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }

    const match = STANDALONE_EMBED_RE.exec(line);
    if (match?.[1] && match[2]) {
      const idx = embeds.length;
      embeds.push({ type: match[1], key: match[2] });
      out.push("");
      out.push(`<div data-rin-embed-slot="RIN_EMBED_SLOT_${idx}"></div>`);
      out.push("");
      continue;
    }
    out.push(line);
  }

  return { source: out.join("\n"), embeds };
}

export function restoreProseEmbedPlaceholders(
  html: string,
  embeds: readonly ProseEmbedRef[],
): string {
  if (!html || embeds.length === 0) return html;
  return html.replace(EMBED_SLOT_RE, (full, rawIndex: string) => {
    const embed = embeds[Number.parseInt(rawIndex, 10)];
    if (!embed) return full;
    return `<div class="rin-embed" data-rin-embed="${escapeAttr(embed.type)}" data-rin-embed-key="${escapeAttr(embed.key)}"></div>`;
  });
}

export function parseProseEmbedPlaceholders(html: string): ProseEmbedRef[] {
  if (!html?.includes("data-rin-embed=")) return [];
  const refs: ProseEmbedRef[] = [];
  EMBED_DIV_RE.lastIndex = 0;
  for (let match = EMBED_DIV_RE.exec(html); match !== null; match = EMBED_DIV_RE.exec(html)) {
    const ref = parseEmbedDivAttrs(match[1] ?? "");
    if (ref) refs.push(ref);
  }
  return refs;
}

export function replaceProseEmbedPlaceholders(
  html: string,
  replacer: (ref: ProseEmbedRef, index: number) => string,
): string {
  if (!html?.includes("data-rin-embed=")) return html;
  let index = 0;
  return html.replace(EMBED_DIV_RE, (full, attrs: string) => {
    const ref = parseEmbedDivAttrs(attrs ?? "");
    if (!ref) return full;
    const current = index;
    index += 1;
    return replacer(ref, current);
  });
}
