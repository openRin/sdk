import type { SiteFaviconVariants } from "@openrin/contracts";

export const FAVICON_STORAGE_KEY = "rin-site-favicon";
export const EMPTY_FAVICON_HREF = "data:,";

export function inferFaviconMimeType(href: string): string | undefined {
  const clean = href.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".ico")) return "image/x-icon";
  return undefined;
}

export interface IosDetectorNavigator {
  readonly userAgent?: string;
  readonly platform?: string;
  readonly maxTouchPoints?: number;
}

export function isIosOrIpadOs(nav?: IosDetectorNavigator): boolean {
  const target = nav ?? (typeof navigator !== "undefined" ? navigator : undefined);
  if (!target) return false;
  const ua = target.userAgent ?? "";
  if (/iP(?:hone|ad|od)/i.test(ua)) return true;
  return target.platform === "MacIntel" && (target.maxTouchPoints ?? 0) > 1;
}

function ensureHeadLink(rel: string): HTMLLinkElement {
  let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!link) {
    link = document.createElement("link");
    link.rel = rel;
    document.head.appendChild(link);
  }
  return link;
}

function withCacheBust(url: string, bustCache: boolean): string {
  if (!bustCache) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}v=${Date.now()}`;
}

export function syncDocumentFavicon(
  siteFavicon?: string | null,
  bustCache = false,
  variants?: SiteFaviconVariants | null,
): void {
  const trimmed = siteFavicon?.trim() ?? "";

  try {
    if (typeof localStorage !== "undefined") {
      if (trimmed) {
        localStorage.setItem(FAVICON_STORAGE_KEY, trimmed);
      } else {
        localStorage.removeItem(FAVICON_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage quota/security errors
  }

  if (typeof document === "undefined") {
    return;
  }

  const iconLink = ensureHeadLink("icon");
  if (!trimmed) {
    if (iconLink.getAttribute("href") !== EMPTY_FAVICON_HREF) {
      iconLink.setAttribute("href", EMPTY_FAVICON_HREF);
    }
    iconLink.removeAttribute("type");
    iconLink.removeAttribute("sizes");
    document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')?.remove();
    return;
  }

  const isSvg = inferFaviconMimeType(trimmed) === "image/svg+xml";
  const md = !isSvg ? variants?.md?.trim() || "" : "";
  const sm = !isSvg ? variants?.sm?.trim() || "" : "";
  const apple = !isSvg ? variants?.apple?.trim() || "" : "";
  const iconRawHref = md || sm || trimmed;
  const iconHref = withCacheBust(iconRawHref, bustCache);

  if (iconLink.getAttribute("href") !== iconHref) {
    iconLink.setAttribute("href", iconHref);
  }
  const mimeType = inferFaviconMimeType(iconRawHref);
  if (mimeType) {
    iconLink.setAttribute("type", mimeType);
  } else {
    iconLink.removeAttribute("type");
  }
  const iconSizes = md ? "64x64" : sm ? "32x32" : null;
  if (iconSizes) {
    iconLink.setAttribute("sizes", iconSizes);
  } else {
    iconLink.removeAttribute("sizes");
  }

  if (isIosOrIpadOs()) {
    const appleHref = withCacheBust(apple || trimmed, bustCache);
    const appleLink = ensureHeadLink("apple-touch-icon");
    if (appleLink.getAttribute("href") !== appleHref) {
      appleLink.setAttribute("href", appleHref);
    }
    if (!isSvg && apple) {
      appleLink.setAttribute("sizes", "180x180");
    } else if (isSvg) {
      appleLink.removeAttribute("sizes");
    } else {
      appleLink.setAttribute("sizes", "180x180");
    }
  }
}
