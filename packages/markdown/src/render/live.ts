import { highlightCodeEdge } from "./highlight.ts";

export const MAX_LIVE_CODE_BYTES = 128 * 1024;
export const MIN_LIVE_HEIGHT = 48;
export const MAX_LIVE_HEIGHT = 2400;
const MAX_LIVE_TITLE_LEN = 160;

export interface LiveFenceMeta {
  title?: string;
  height?: number;
}

const LIVE_LANG_RE = /^html[ \t]+live(?:[ \t]+(.*))?$/i;
const LIVE_ATTR_RE = /([a-z][a-z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function clampHeight(raw: number): number | undefined {
  if (!Number.isFinite(raw)) return undefined;
  const rounded = Math.round(raw);
  if (rounded <= 0) return undefined;
  return Math.min(MAX_LIVE_HEIGHT, Math.max(MIN_LIVE_HEIGHT, rounded));
}

/**
 * Parse a fenced code block info string for ` ```html live ... `.
 * Returns `null` for plain ` ```html ` or any other language.
 */
export function parseLiveFenceInfo(rawLang: string): LiveFenceMeta | null {
  const trimmed = (rawLang || "").trim();
  if (!trimmed) return null;
  const match = LIVE_LANG_RE.exec(trimmed);
  if (!match) return null;

  const rest = match[1]?.trim() ?? "";
  const meta: LiveFenceMeta = {};
  if (!rest) return meta;

  LIVE_ATTR_RE.lastIndex = 0;
  for (let attr = LIVE_ATTR_RE.exec(rest); attr !== null; attr = LIVE_ATTR_RE.exec(rest)) {
    const name = attr[1]?.toLowerCase();
    const rawVal = attr[2] ?? attr[3] ?? attr[4] ?? "";
    if (name === "title") {
      const title = rawVal.trim().slice(0, MAX_LIVE_TITLE_LEN);
      if (title) meta.title = title;
    } else if (name === "height") {
      const parsed = Number.parseInt(rawVal.trim(), 10);
      const clamped = clampHeight(parsed);
      if (clamped !== undefined) meta.height = clamped;
    }
  }

  return meta;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Encode UTF-8 source text to Base64 without relying on Node `Buffer`.
 */
export function encodeLiveCode(source: string): string {
  const bytes = textEncoder.encode(source);
  const CHUNK_SIZE = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + CHUNK_SIZE);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Decode Base64 UTF-8 payload produced by `encodeLiveCode`.
 */
export function decodeLiveCode(encoded: string): string {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return textDecoder.decode(bytes);
}

/**
 * Render a trusted ` ```html live ` fence into a lazy-mounted figure placeholder.
 * Raw HTML/JS source stays base64-encoded inside `data-rin-live-code` so RSS/Atom,
 * search plain-text extraction, and no-JS readers see only a concise fallback line.
 */
export function renderLiveBlockHtml(code: string, meta: LiveFenceMeta): string {
  if (!code.trim() || textEncoder.encode(code).byteLength > MAX_LIVE_CODE_BYTES) {
    return highlightCodeEdge(code, "html");
  }

  const encoded = encodeLiveCode(code);
  const titleAttr = meta.title ? ` data-rin-live-title="${escapeAttr(meta.title)}"` : "";
  const heightAttr =
    meta.height !== undefined ? ` data-rin-live-height="${String(meta.height)}"` : "";
  const stageStyle =
    meta.height !== undefined ? ` style="min-height: ${String(meta.height)}px"` : "";
  const fallbackText = meta.title
    ? `Interactive demo: ${escapeHtmlText(meta.title)}`
    : "Interactive demo";
  const captionHtml = meta.title
    ? `<figcaption class="rin-live-caption">${escapeHtmlText(meta.title)}</figcaption>`
    : "";

  return (
    `<figure class="rin-live" data-rin-live="1" data-rin-live-code="${encoded}"${titleAttr}${heightAttr}>` +
    `<div class="rin-live-stage"${stageStyle}>` +
    `<p class="rin-live-fallback">${fallbackText}</p>` +
    `</div>` +
    captionHtml +
    `</figure>`
  );
}
