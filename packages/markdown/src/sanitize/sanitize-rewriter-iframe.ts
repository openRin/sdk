import {
  decodeHtmlEntities,
  escapeAttrValue,
  IFRAME_ALLOWED_ATTRS,
  SAFE_SRCDOC_SANDBOX_TOKENS,
  sanitizeIframeSrc,
  sanitizeInlineStyle,
  VALID_IFRAME_LOADING,
  VALID_IFRAME_REFERRER_POLICIES,
} from "./sanitize-rules.ts";

export interface RewriterElement {
  tagName: string;
  attributes: Iterable<[string, string]>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): unknown;
  removeAttribute(name: string): unknown;
  remove(): unknown;
  removeAndKeepContent(): unknown;
  setInnerContent(content: string): unknown;
}

export interface RewriterComment {
  remove(): unknown;
}

export interface RewriterText {
  text: string;
  lastInTextNode: boolean;
  remove(): unknown;
  replace(content: string, opts?: { html?: boolean }): unknown;
}

export interface RewriterInstance {
  onDocument(handlers: { comments?(comment: RewriterComment): void }): RewriterInstance;
  on(
    selector: string,
    handlers: { element?(el: RewriterElement): void; text?(chunk: RewriterText): void },
  ): RewriterInstance;
  transform(response: Response): Response;
}

export interface RewriterConstructor {
  new (): RewriterInstance;
}

export function handleIframeElement(
  el: RewriterElement,
  styleCache: Map<string, string | null>,
): void {
  const attrs = [...(el.attributes as unknown as Iterable<[string, string]>)];
  const parsed = new Map<string, string>();
  const rawNames = new Map<string, string>();

  for (const [rawName, rawVal] of attrs) {
    const attrName = rawName.toLowerCase();
    if (
      attrName.startsWith("on") ||
      (!IFRAME_ALLOWED_ATTRS.has(attrName) &&
        !attrName.startsWith("aria-") &&
        !attrName.startsWith("data-"))
    ) {
      el.removeAttribute(rawName);
      continue;
    }
    parsed.set(attrName, rawVal);
    rawNames.set(attrName, rawName);
  }

  const rawSrc = parsed.get("src");
  const safeSrc = typeof rawSrc === "string" ? sanitizeIframeSrc(rawSrc) : null;
  const hasSrcdoc = parsed.has("srcdoc");
  if (!safeSrc && !hasSrcdoc) {
    el.remove();
    return;
  }

  el.setInnerContent("");

  if (safeSrc) {
    if (rawSrc !== safeSrc) {
      el.setAttribute(rawNames.get("src") ?? "src", safeSrc);
    }
  } else if (parsed.has("src")) {
    el.removeAttribute(rawNames.get("src") ?? "src");
  }

  if (hasSrcdoc) {
    const decodedSrcdoc = decodeHtmlEntities(parsed.get("srcdoc") ?? "");
    el.setAttribute(rawNames.get("srcdoc") ?? "srcdoc", escapeAttrValue(decodedSrcdoc, true));
  }

  if (parsed.has("style")) {
    const rawStyle = parsed.get("style") ?? "";
    const safeStyle = rawStyle ? sanitizeInlineStyle(rawStyle, styleCache) : null;
    if (safeStyle) {
      if (safeStyle !== rawStyle) el.setAttribute(rawNames.get("style") ?? "style", safeStyle);
    } else {
      el.removeAttribute(rawNames.get("style") ?? "style");
    }
  }

  if (hasSrcdoc) {
    const rawSandbox = parsed.get("sandbox");
    if (rawSandbox !== undefined) {
      const kept = Array.from(
        new Set(
          rawSandbox
            .trim()
            .toLowerCase()
            .split(/\s+/)
            .filter((token) => SAFE_SRCDOC_SANDBOX_TOKENS.has(token)),
        ),
      );
      el.setAttribute(rawNames.get("sandbox") ?? "sandbox", kept.join(" "));
    } else {
      el.setAttribute("sandbox", "allow-scripts");
    }
  }

  const rawLoading = parsed.get("loading")?.trim().toLowerCase() ?? "";
  const loading = VALID_IFRAME_LOADING.has(rawLoading) ? rawLoading : "lazy";
  if (parsed.get("loading") !== loading) {
    el.setAttribute(rawNames.get("loading") ?? "loading", loading);
  }

  const rawRef = parsed.get("referrerpolicy")?.trim().toLowerCase() ?? "";
  if (VALID_IFRAME_REFERRER_POLICIES.has(rawRef)) {
    if (parsed.get("referrerpolicy") !== rawRef) {
      el.setAttribute(rawNames.get("referrerpolicy") ?? "referrerpolicy", rawRef);
    }
  } else if (safeSrc) {
    el.setAttribute(
      rawNames.get("referrerpolicy") ?? "referrerpolicy",
      "strict-origin-when-cross-origin",
    );
  } else if (parsed.has("referrerpolicy")) {
    el.removeAttribute(rawNames.get("referrerpolicy") ?? "referrerpolicy");
  }
}
