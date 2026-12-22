import type { EntryFeatures, TocItem } from "@openrin/contracts";
import { Marked } from "marked";
import { transformCallouts } from "./render/callouts.ts";
import { preprocessProseEmbeds, restoreProseEmbedPlaceholders } from "./render/embeds.ts";
import { extractFootnotes, renderFootnotesSection } from "./render/footnotes.ts";
import { highlightCodeEdge } from "./render/highlight.ts";
import { renderMarkdownImage } from "./render/image-dimensions.ts";
import { parseLiveFenceInfo, renderLiveBlockHtml } from "./render/live.ts";
import { preprocessMathPlaceholders, restoreMathPlaceholdersAsRaw } from "./render/math.ts";
import { sanitizeRenderedHtmlRewriter } from "./sanitize/sanitize-rewriter.ts";
import { extractPlainText, slugifyHeading } from "./text.ts";
import { type CompiledMarkdownResult, RENDER_VERSION, type SanitizeHtmlOptions } from "./types.ts";

let edgeMarkedStandard: Marked | null = null;
let edgeMarkedLive: Marked | null = null;
function createEdgeMarked(allowLive: boolean): Marked {
  const instance = new Marked({
    gfm: true,
    breaks: true,
  });
  instance.use({
    renderer: {
      code({ text, lang }) {
        const rawLang = (lang || "").trim();
        const liveMeta = parseLiveFenceInfo(rawLang);
        if (liveMeta) {
          if (allowLive) {
            return `${renderLiveBlockHtml(text, liveMeta)}\n`;
          }
          return `${highlightCodeEdge(text, "html")}\n`;
        }
        const language = rawLang.toLowerCase();
        if (language === "mermaid") {
          const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          return `<pre data-language="mermaid"><code>${escaped}</code></pre>\n`;
        }
        return `${highlightCodeEdge(text, language)}\n`;
      },
      image: renderMarkdownImage,
    },
  });
  return instance;
}
function getEdgeMarked(allowLive = false): Marked {
  if (allowLive) {
    if (!edgeMarkedLive) edgeMarkedLive = createEdgeMarked(true);
    return edgeMarkedLive;
  }
  if (!edgeMarkedStandard) edgeMarkedStandard = createEdgeMarked(false);
  return edgeMarkedStandard;
}

export function injectHeadingIdsAndExtractToc(html: string): {
  html: string;
  toc: TocItem[];
} {
  if (!/<h[1-6]\b/i.test(html)) {
    return { html, toc: [] };
  }
  const toc: TocItem[] = [];
  const usedIds = new Map<string, number>();

  const updatedHtml = html.replace(
    /<h([1-6])([^>]*)>([\s\S]*?)<\/h\1>/gi,
    (_, levelStr: string, rawAttrs: string, innerHtml: string) => {
      const depth = Number.parseInt(levelStr, 10);
      const plain = extractPlainText(innerHtml);
      const existingIdMatch = rawAttrs.match(/\bid\s*=\s*"([^"]+)"/i);

      const baseId = existingIdMatch?.[1]?.trim() || slugifyHeading(plain);
      let id = baseId;
      let nextSuffix = (usedIds.get(baseId) ?? 0) + 1;
      while (usedIds.has(id)) {
        nextSuffix = Math.max(2, nextSuffix);
        id = `${baseId}-${nextSuffix}`;
        nextSuffix += 1;
      }
      usedIds.set(baseId, nextSuffix - 1);
      usedIds.set(id, 1);

      toc.push({ id, text: plain, depth });

      const attrsWithoutId = rawAttrs.replace(/\s*\bid\s*=\s*"[^"]*"/gi, "");
      return `<h${depth}${attrsWithoutId} id="${id}">${innerHtml}</h${depth}>`;
    },
  );

  return { html: updatedHtml, toc };
}

export function detectFeatures(markdown: string, html: string): EntryFeatures {
  const hasLive = /data-rin-live="1"/i.test(html);
  return {
    hasCode: /<pre[\s>]/i.test(html) || /```/.test(markdown),
    hasMath:
      /data-rin-math=/i.test(html) ||
      /class="[^"]*katex/i.test(html) ||
      /<math[\s>]/i.test(html) ||
      /\$\$[\s\S]+?\$\$/.test(markdown),
    hasMermaid: /data-language="mermaid"/i.test(html) || /```mermaid\b/i.test(markdown),
    hasImages: /<img[\s>]/i.test(html) || /!\[[^\]]*\]\([^)]+\)/.test(markdown),
    ...(hasLive ? { hasLive: true } : {}),
  };
}

export interface MarkdownPluginHooks extends SanitizeHtmlOptions {
  beforeParse?: ReadonlyArray<(markdown: string) => string>;
  afterRender?: ReadonlyArray<(html: string, markdown: string) => string>;
}

let rawMarkedInstance: Marked | null = null;
function getRawMarked(): Marked {
  if (!rawMarkedInstance) {
    rawMarkedInstance = new Marked({
      gfm: true,
      breaks: true,
    });
    rawMarkedInstance.use({
      renderer: {
        image: renderMarkdownImage,
      },
    });
  }
  return rawMarkedInstance;
}

export function renderMarkdownRaw(markdown: string): string {
  const source = markdown || "";
  if (!source.trim()) {
    return "";
  }
  const marked = getRawMarked();
  const { source: bodySource, footnotes } = extractFootnotes(source);
  const bodyHtml = marked.parse(bodySource, { async: false }) as string;
  const footnotesHtml = renderFootnotesSection(
    footnotes,
    (md) => marked.parse(md, { async: false }) as string,
  );
  return footnotesHtml ? `${bodyHtml}${footnotesHtml}` : bodyHtml;
}

export async function renderMarkdownEdgeFallback(
  markdown: string,
  hooks?: MarkdownPluginHooks,
): Promise<CompiledMarkdownResult> {
  let source = markdown || "";
  if (hooks?.beforeParse && hooks.beforeParse.length > 0) {
    for (const fn of hooks.beforeParse) {
      source = fn(source);
    }
  }
  const allowLiveBlocks = Boolean(hooks?.allowLiveBlocks ?? hooks?.allowStyleBlocks);
  const { source: embedsPrepared, embeds } = preprocessProseEmbeds(source);
  const { source: mathPrepared, mathSlots } = preprocessMathPlaceholders(embedsPrepared);
  const { source: preparedSource, footnotes } = extractFootnotes(mathPrepared);
  const edgeMarked = getEdgeMarked(allowLiveBlocks);
  const bodyHtml = edgeMarked.parse(preparedSource, { async: false }) as string;
  const footnotesHtml = renderFootnotesSection(
    footnotes,
    (md) => edgeMarked.parse(md, { async: false }) as string,
  );
  const parsedHtml = restoreProseEmbedPlaceholders(
    restoreMathPlaceholdersAsRaw(`${bodyHtml}${footnotesHtml}`, mathSlots),
    embeds,
  );
  let htmlCandidate = transformCallouts(parsedHtml);
  if (hooks?.afterRender && hooks.afterRender.length > 0) {
    for (const fn of hooks.afterRender) {
      htmlCandidate = fn(htmlCandidate, source);
    }
  }
  const sanitized = await sanitizeRenderedHtmlRewriter(htmlCandidate, {
    allowStyleBlocks: hooks?.allowStyleBlocks,
    allowLiveBlocks,
  });
  const { html, toc } = injectHeadingIdsAndExtractToc(sanitized);

  return {
    renderedHtml: html,
    plainText: extractPlainText(html),
    toc,
    features: detectFeatures(source, html),
    ...(embeds.length > 0 ? { embeds } : {}),
    renderVersion: RENDER_VERSION,
    renderMode: "edge-fallback",
  };
}

export {
  extractImagesFromMarkdown,
  joinMarkdownBlocks,
  splitMarkdownBlocks,
} from "./render/blocks.ts";
export { transformCallouts } from "./render/callouts.ts";
export {
  extractProseEmbeds,
  type ProseEmbedRef,
  parseProseEmbedPlaceholders,
  replaceProseEmbedPlaceholders,
} from "./render/embeds.ts";
export { highlightCodeEdge } from "./render/highlight.ts";
export {
  type ImageFragmentDimensions,
  parseImageFragmentDimensions,
} from "./render/image-dimensions.ts";
export {
  decodeLiveCode,
  encodeLiveCode,
  type LiveFenceMeta,
  MAX_LIVE_CODE_BYTES,
  MAX_LIVE_HEIGHT,
  MIN_LIVE_HEIGHT,
  parseLiveFenceInfo,
} from "./render/live.ts";
export { sanitizeRenderedHtmlRewriter as sanitizeRenderedHtml } from "./sanitize/sanitize-rewriter.ts";
export { sanitizeSvg } from "./sanitize/sanitize-svg.ts";
export { extractPlainText, slugifyHeading } from "./text.ts";
export {
  type CompiledMarkdownResult,
  RENDER_VERSION,
  type SanitizeHtmlOptions,
} from "./types.ts";
