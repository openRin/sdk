export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const URL_RE = /https?:\/\/[^\s<>"'。，、；：！？（）【】《》「」]+/gi;
const TRAILING_PUNCT_RE = /[.,;)\]]$/;

function splitTrailingPunctuation(rawUrl: string): { url: string; trailing: string } {
  let url = rawUrl;
  let trailing = "";
  while (url.length > 0 && TRAILING_PUNCT_RE.test(url)) {
    const last = url[url.length - 1]!;
    if (last === ")") {
      const opens = (url.match(/\(/g) ?? []).length;
      const closes = (url.match(/\)/g) ?? []).length;
      if (closes <= opens) break;
    } else if (last === "]") {
      const opens = (url.match(/\[/g) ?? []).length;
      const closes = (url.match(/\]/g) ?? []).length;
      if (closes <= opens) break;
    }
    url = url.slice(0, -1);
    trailing = last + trailing;
  }
  return { url, trailing };
}

/**
 * HTML-escape plain text and linkify `http://` / `https://` URLs safely into
 * clickable `<a>` elements. Non-HTTP schemes and HTML tags remain escaped.
 */
export function linkifyPlainTextToHtml(plainText: string): string {
  if (!plainText) return "";
  let out = "";
  let lastIndex = 0;
  URL_RE.lastIndex = 0;

  let match = URL_RE.exec(plainText);
  while (match !== null) {
    const start = match.index;
    if (start > lastIndex) {
      out += escapeHtml(plainText.slice(lastIndex, start));
    }
    const { url, trailing } = splitTrailingPunctuation(match[0]);
    if (/^https?:\/\/[^/\s]+/i.test(url)) {
      const escapedUrl = escapeHtml(url);
      out += `<a href="${escapedUrl}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline;word-break:break-all;">${escapedUrl}</a>`;
    } else {
      out += escapeHtml(url);
    }
    if (trailing) {
      out += escapeHtml(trailing);
    }
    lastIndex = start + match[0].length;
    match = URL_RE.exec(plainText);
  }

  if (lastIndex < plainText.length) {
    out += escapeHtml(plainText.slice(lastIndex));
  }
  return out;
}

export function resolveEffectiveSiteOrigin(
  siteOriginOverride: string | undefined,
  envSiteOrigin: string | undefined,
): string {
  return (siteOriginOverride?.trim() || envSiteOrigin?.trim() || "").replace(/\/+$/, "");
}

export function resolvePayloadSiteOrigin(
  payload: Record<string, unknown>,
  explicitSiteOrigin?: string,
): string | undefined {
  const explicit = explicitSiteOrigin?.trim();
  if (explicit) return explicit;
  const fromPayload = typeof payload.siteOrigin === "string" ? payload.siteOrigin.trim() : "";
  return fromPayload || undefined;
}
