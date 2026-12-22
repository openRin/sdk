import {
  handleIframeElement,
  type RewriterComment,
  type RewriterConstructor,
  type RewriterElement,
  type RewriterText,
} from "./sanitize-rewriter-iframe.ts";
import {
  ALLOWED_TAGS,
  DANGEROUS_CONTAINER_TAG_SET,
  GLOBAL_ALLOWED_ATTRS,
  isSafeUri,
  type SanitizeHtmlOptions,
  sanitizeInlineStyle,
  sanitizeStyleBlockContent,
  TAG_ALLOWED_ATTRS,
} from "./sanitize-rules.ts";

const DANGEROUS_SELECTOR = Array.from(DANGEROUS_CONTAINER_TAG_SET).join(", ");
const DANGEROUS_SELECTOR_ALLOW_STYLE = Array.from(DANGEROUS_CONTAINER_TAG_SET)
  .filter((tag) => tag !== "style")
  .join(", ");

function handleStyleElement(el: RewriterElement): void {
  const attrs = [...(el.attributes as unknown as Iterable<[string, string]>)];
  for (const [rawName, rawVal] of attrs) {
    const name = rawName.toLowerCase();
    if (name !== "media" || /[<>]/.test(rawVal)) {
      el.removeAttribute(rawName);
    }
  }
}

function handleAllowedElement(
  el: RewriterElement,
  styleCache: Map<string, string | null>,
  allowStyleBlocks: boolean,
  allowLiveBlocks: boolean,
): void {
  const tagName = el.tagName.toLowerCase();
  if (tagName === "iframe" || (allowStyleBlocks && tagName === "style")) {
    return;
  }
  if (DANGEROUS_CONTAINER_TAG_SET.has(tagName)) {
    return;
  }
  if (!ALLOWED_TAGS.has(tagName)) {
    el.removeAndKeepContent();
    return;
  }

  const attrs = [...(el.attributes as unknown as Iterable<[string, string]>)];
  if (tagName === "input") {
    let hasChecked = false;
    for (const [rawName] of attrs) {
      const name = rawName.toLowerCase();
      if (name === "checked") hasChecked = true;
      if (name !== "checked" && name !== "disabled") {
        el.removeAttribute(rawName);
      }
    }
    el.setAttribute("type", "checkbox");
    if (hasChecked) el.setAttribute("checked", "");
    el.setAttribute("disabled", "");
    return;
  }

  const tagSpecific = TAG_ALLOWED_ATTRS[tagName];
  let hasExternalTargetBlank = false;
  let hasRel = false;

  for (const [rawName, rawVal] of attrs) {
    const attrName = rawName.toLowerCase();
    if (attrName.startsWith("on") || attrName === "srcdoc" || attrName === "formaction") {
      el.removeAttribute(rawName);
      continue;
    }
    if (
      !allowLiveBlocks &&
      (attrName === "data-rin-live" || attrName.startsWith("data-rin-live-"))
    ) {
      el.removeAttribute(rawName);
      continue;
    }
    const isAllowed =
      GLOBAL_ALLOWED_ATTRS.has(attrName) ||
      Boolean(tagSpecific?.has(attrName)) ||
      attrName.startsWith("aria-") ||
      attrName.startsWith("data-");
    if (!isAllowed) {
      el.removeAttribute(rawName);
      continue;
    }

    if (
      attrName === "href" ||
      attrName === "src" ||
      attrName === "poster" ||
      attrName === "xlink:href"
    ) {
      if (!isSafeUri(rawVal, tagName, attrName)) {
        el.removeAttribute(rawName);
      }
      continue;
    }

    if (attrName === "style") {
      const safeStyle = sanitizeInlineStyle(rawVal, styleCache, allowStyleBlocks);
      if (!safeStyle) {
        el.removeAttribute(rawName);
      } else if (safeStyle !== rawVal) {
        el.setAttribute(rawName, safeStyle);
      }
      continue;
    }

    if (tagName === "a" && attrName === "target" && rawVal === "_blank") {
      hasExternalTargetBlank = true;
    } else if (tagName === "a" && attrName === "rel") {
      hasRel = true;
      const tokens = rawVal.split(/\s+/).filter(Boolean);
      let changed = false;
      if (!tokens.includes("noopener")) {
        tokens.push("noopener");
        changed = true;
      }
      if (!tokens.includes("noreferrer")) {
        tokens.push("noreferrer");
        changed = true;
      }
      if (changed) el.setAttribute(rawName, tokens.join(" "));
    }
  }

  if (tagName === "a" && hasExternalTargetBlank && !hasRel) {
    el.setAttribute("rel", "noopener noreferrer");
  }
}

/**
 * Native Rust-backed streaming HTML/SVG sanitizer using Cloudflare Workers `HTMLRewriter`.
 */
export async function sanitizeRenderedHtmlRewriter(
  html: string,
  options?: SanitizeHtmlOptions,
): Promise<string> {
  if (!html) {
    return "";
  }
  const allowStyleBlocks = Boolean(options?.allowStyleBlocks);
  const allowLiveBlocks = Boolean(options?.allowLiveBlocks ?? options?.allowStyleBlocks);
  const styleCache = new Map<string, string | null>();
  const HTMLRewriterCtor = (globalThis as unknown as { HTMLRewriter: RewriterConstructor })
    .HTMLRewriter;
  const rewriter = new HTMLRewriterCtor()
    .onDocument({
      comments(c: RewriterComment) {
        c.remove();
      },
    })
    .on(allowStyleBlocks ? DANGEROUS_SELECTOR_ALLOW_STYLE : DANGEROUS_SELECTOR, {
      element(el: RewriterElement) {
        el.remove();
      },
    });

  if (allowStyleBlocks) {
    let styleChunks: string[] = [];
    rewriter.on("style", {
      element(el: RewriterElement) {
        styleChunks = [];
        handleStyleElement(el);
      },
      text(chunk: RewriterText) {
        styleChunks.push(chunk.text);
        if (!chunk.lastInTextNode) {
          chunk.remove();
          return;
        }
        const safeCss = sanitizeStyleBlockContent(styleChunks.join(""));
        styleChunks = [];
        chunk.replace(safeCss, { html: true });
      },
    });
  }

  rewriter
    .on("iframe", {
      element(el: RewriterElement) {
        handleIframeElement(el, styleCache);
      },
    })
    .on("*", {
      element(el: RewriterElement) {
        handleAllowedElement(el, styleCache, allowStyleBlocks, allowLiveBlocks);
      },
    });

  const out = await rewriter.transform(new Response(html)).text();
  return out.trim();
}
