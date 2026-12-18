const RAW_HTML_TAG_RE =
  /<\s*(?:!doctype|html|div|section|footer|nav|header|main|article|aside|p|span|a|img|svg|style|script|link|iframe|ul|ol|li|table|br|hr)\b/i;

const SAFE_LINK_HREF_RE = /^(?:https?:\/\/|\/(?!\/)|mailto:)/i;

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderInlineMarkdown(text: string): string {
  const tokens: string[] = [];
  const stash = (html: string): string => `<rin:${tokens.push(html) - 1}>`;

  let out = escapeHtml(text);
  out = out.replace(/`([^`\r\n]+)`/g, (_, code: string) => stash(`<code>${code}</code>`));
  out = out.replace(/\[([^[\]\r\n]+)\]\(([^\s()<>]+)\)/g, (match, label: string, href: string) => {
    if (!SAFE_LINK_HREF_RE.test(href)) return match;
    const safeHref = href.replace(/"/g, "&quot;");
    return `${stash(`<a href="${safeHref}">`)}${label}</a>`;
  });
  out = out
    .replace(/\*\*([^*\r\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^\s*\r\n](?:[^*\r\n]*[^\s*\r\n])?)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/\r?\n/g, "<br>");
  return out.replace(/<rin:(\d+)>/g, (_, idx: string) => tokens[Number(idx)] ?? "");
}

export function renderSiteFooterHtml(footerMd: string): string {
  const trimmed = footerMd.trim();
  if (!trimmed) {
    return "";
  }
  if (RAW_HTML_TAG_RE.test(footerMd)) {
    return footerMd;
  }
  return trimmed
    .split(/\r?\n[ \t]*\r?\n+/)
    .map((paragraph) => `<p>${renderInlineMarkdown(paragraph.trim())}</p>`)
    .join("\n");
}
