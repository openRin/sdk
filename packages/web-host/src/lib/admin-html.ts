import type { SiteFaviconVariants } from "@openrin/contracts/lite";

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

function buildIconLinkTag(href: string, sizes?: string): string {
  const safeHref = escapeHtmlAttr(href);
  const mime = inferFaviconMimeType(href);
  const sizesAttr = sizes ? ` sizes="${sizes}"` : "";
  const typeAttr = mime ? ` type="${mime}"` : "";
  return `<link rel="icon" href="${safeHref}"${sizesAttr}${typeAttr} />`;
}

const EMPTY_ICON_LINK_RE = /<link\s+rel=["']icon["']\s+href=["']data:,["']\s*\/?>/i;

export interface InjectFaviconOptions {
  readonly includeAppleTouchIcon?: boolean;
  readonly variants?: SiteFaviconVariants;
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
  const includeApple = options?.includeAppleTouchIcon ?? true;
  const isSvg = inferFaviconMimeType(trimmed) === "image/svg+xml";
  const sm = !isSvg ? options?.variants?.sm?.trim() || "" : "";
  const md = !isSvg ? options?.variants?.md?.trim() || "" : "";
  const apple = !isSvg ? options?.variants?.apple?.trim() || "" : "";

  if (!isSvg && (sm || md || apple)) {
    const tags: string[] = [];
    if (sm) tags.push(buildIconLinkTag(sm, "32x32"));
    if (md) tags.push(buildIconLinkTag(md, "64x64"));
    if (tags.length === 0) tags.push(buildIconLinkTag(trimmed));
    if (includeApple) {
      tags.push(
        `<link rel="apple-touch-icon" href="${escapeHtmlAttr(apple || trimmed)}" sizes="180x180" />`,
      );
    }
    return html.replace(EMPTY_ICON_LINK_RE, tags.join("\n    "));
  }

  const safeHref = escapeHtmlAttr(trimmed);
  const iconTag = buildIconLinkTag(trimmed);
  const replacement = includeApple
    ? `${iconTag}\n    <link rel="apple-touch-icon" href="${safeHref}" />`
    : iconTag;
  return html.replace(EMPTY_ICON_LINK_RE, replacement);
}
