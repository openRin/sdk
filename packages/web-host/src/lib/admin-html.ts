function inferFaviconMimeType(href: string): string | undefined {
  const clean = href.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".ico")) return "image/x-icon";
  return undefined;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const EMPTY_ICON_LINK_RE = /<link\s+rel=["']icon["']\s+href=["']data:,["']\s*\/?>/i;

export interface InjectFaviconOptions {
  readonly includeAppleTouchIcon?: boolean;
}

export function injectFaviconIntoAdminHtml(
  html: string,
  siteFavicon: string,
  options?: InjectFaviconOptions,
): string {
  const trimmed = siteFavicon.trim();
  if (!trimmed || !EMPTY_ICON_LINK_RE.test(html)) {
    return html;
  }
  const safeHref = escapeHtmlAttr(trimmed);
  const mime = inferFaviconMimeType(trimmed);
  const typeAttr = mime ? ` type="${mime}"` : "";
  const iconTag = `<link rel="icon" href="${safeHref}"${typeAttr} />`;
  const includeApple = options?.includeAppleTouchIcon ?? true;
  const replacement = includeApple
    ? `${iconTag}\n    <link rel="apple-touch-icon" href="${safeHref}" />`
    : iconTag;
  return html.replace(EMPTY_ICON_LINK_RE, replacement);
}
