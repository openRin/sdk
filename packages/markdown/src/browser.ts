import { Marked } from "marked";
import {
  detectFeatures,
  extractPlainText,
  highlightCodeEdge,
  injectHeadingIdsAndExtractToc,
} from "./edge.ts";
import { transformCallouts } from "./render/callouts.ts";
import { preprocessProseEmbeds, restoreProseEmbedPlaceholders } from "./render/embeds.ts";
import { extractFootnotes, renderFootnotesSection } from "./render/footnotes.ts";
import { renderMarkdownImage } from "./render/image-dimensions.ts";
import { parseLiveFenceInfo, renderLiveBlockHtml } from "./render/live.ts";
import {
  escapeMathHtml,
  preprocessMathPlaceholders,
  restoreMathPlaceholdersAsRaw,
} from "./render/math.ts";
import { sanitizeRenderedHtml } from "./sanitize/sanitize.ts";
import {
  type CompiledMarkdownResult,
  type HookedMarkdownOptions,
  RENDER_VERSION,
  type SanitizeHtmlOptions,
} from "./types.ts";

interface CodeBlockSlot {
  id: string;
  lang: string;
  code: string;
}

let syncMarkedStandard: Marked | null = null;
let syncMarkedLive: Marked | null = null;
function createSyncMarked(allowLive: boolean): Marked {
  const instance = new Marked({ gfm: true, breaks: true });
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
          const escaped = escapeMathHtml(text);
          return `<pre data-language="mermaid"><code>${escaped}</code></pre>\n`;
        }
        return `${highlightCodeEdge(text, language)}\n`;
      },
      image: renderMarkdownImage,
    },
  });
  return instance;
}
function getSyncMarked(allowLive = false): Marked {
  if (allowLive) {
    if (!syncMarkedLive) syncMarkedLive = createSyncMarked(true);
    return syncMarkedLive;
  }
  if (!syncMarkedStandard) syncMarkedStandard = createSyncMarked(false);
  return syncMarkedStandard;
}

const hookedMarked = new Marked({ gfm: true, breaks: true });
hookedMarked.use({
  renderer: {
    code({ text, lang }) {
      const language = (lang || "").trim();
      const encoded = encodeURIComponent(text);
      return `<div data-rin-code-lang="${encodeURIComponent(language)}" data-rin-code-body="${encoded}"></div>\n`;
    },
    image: renderMarkdownImage,
  },
});

const HOOKED_CODE_SLOT_RE =
  /<div data-rin-code-lang="([^"]*)" data-rin-code-body="([^"]*)"><\/div>/g;

export async function renderMarkdownWithHooks(
  markdown: string,
  options: HookedMarkdownOptions = {},
): Promise<CompiledMarkdownResult> {
  const allowLiveBlocks = Boolean(options.allowLiveBlocks ?? options.allowStyleBlocks);
  const { source: embedsPrepared, embeds } = preprocessProseEmbeds(markdown || "");
  const { source: mathPrepared, mathSlots } = options.renderMath
    ? preprocessMathPlaceholders(embedsPrepared)
    : { source: embedsPrepared, mathSlots: [] };
  const { source, footnotes } = extractFootnotes(mathPrepared);
  const codeSlots: CodeBlockSlot[] = [];

  let rawHtml = (await hookedMarked.parse(source, { async: true })) as string;
  rawHtml += renderFootnotesSection(
    footnotes,
    (md) => hookedMarked.parse(md, { async: false }) as string,
  );
  rawHtml = rawHtml.replace(HOOKED_CODE_SLOT_RE, (_match, rawLang: string, rawBody: string) => {
    const id = `RIN_CODE_SLOT_${codeSlots.length}`;
    codeSlots.push({
      id,
      lang: decodeURIComponent(rawLang),
      code: decodeURIComponent(rawBody),
    });
    return `<div data-rin-code="${id}"></div>`;
  });

  if (options.renderMath) {
    for (const slot of mathSlots) {
      let rendered: string;
      try {
        rendered = await options.renderMath(slot.expr, slot.displayMode);
      } catch {
        rendered = escapeMathHtml(slot.expr);
      }
      const marker = slot.displayMode
        ? `<div data-rin-math="${slot.id}"></div>`
        : `<span data-rin-math="${slot.id}"></span>`;
      rawHtml = rawHtml.replace(marker, () => rendered);
    }
  }

  for (const slot of codeSlots) {
    let replacement: string;
    const liveMeta = parseLiveFenceInfo(slot.lang);
    const normalizedLang = slot.lang.trim().toLowerCase();
    if (liveMeta) {
      replacement = allowLiveBlocks
        ? renderLiveBlockHtml(slot.code, liveMeta)
        : highlightCodeEdge(slot.code, "html");
    } else if (normalizedLang === "mermaid" && options.renderMermaid) {
      try {
        const svg = await options.renderMermaid(slot.code);
        replacement = `<div class="rin-mermaid" data-language="mermaid">${svg}</div>`;
      } catch {
        replacement = `<pre data-language="mermaid"><code>${escapeMathHtml(slot.code)}</code></pre>`;
      }
    } else if (options.highlightCode) {
      try {
        replacement = await options.highlightCode(slot.code, normalizedLang || "text");
      } catch {
        replacement = highlightCodeEdge(slot.code, normalizedLang || "text");
      }
    } else {
      replacement = highlightCodeEdge(slot.code, normalizedLang || "text");
    }

    rawHtml = rawHtml.replace(`<div data-rin-code="${slot.id}"></div>`, () => replacement);
  }

  const sanitized = sanitizeRenderedHtml(
    transformCallouts(restoreProseEmbedPlaceholders(rawHtml, embeds)),
    {
      allowStyleBlocks: options.allowStyleBlocks,
      allowLiveBlocks,
    },
  );
  const { html, toc } = injectHeadingIdsAndExtractToc(sanitized);

  return {
    renderedHtml: html,
    plainText: extractPlainText(html),
    toc,
    features: detectFeatures(markdown, html),
    ...(embeds.length > 0 ? { embeds } : {}),
    renderVersion: RENDER_VERSION,
    renderMode: "edge-fallback",
  };
}

export function renderMarkdownEdgeSync(
  markdown: string,
  options?: SanitizeHtmlOptions,
): CompiledMarkdownResult {
  const raw = markdown || "";
  const allowLiveBlocks = Boolean(options?.allowLiveBlocks ?? options?.allowStyleBlocks);
  const syncMarked = getSyncMarked(allowLiveBlocks);
  const { source: embedsPrepared, embeds } = preprocessProseEmbeds(raw);
  const { source: mathPrepared, mathSlots } = preprocessMathPlaceholders(embedsPrepared);
  const { source, footnotes } = extractFootnotes(mathPrepared);
  const bodyHtml = syncMarked.parse(source, { async: false }) as string;
  const footnotesHtml = renderFootnotesSection(
    footnotes,
    (md) => syncMarked.parse(md, { async: false }) as string,
  );
  const rawHtml = restoreProseEmbedPlaceholders(
    restoreMathPlaceholdersAsRaw(`${bodyHtml}${footnotesHtml}`, mathSlots),
    embeds,
  );
  const sanitized = sanitizeRenderedHtml(transformCallouts(rawHtml), {
    allowStyleBlocks: options?.allowStyleBlocks,
    allowLiveBlocks,
  });
  const { html, toc } = injectHeadingIdsAndExtractToc(sanitized);
  return {
    renderedHtml: html,
    plainText: extractPlainText(html),
    toc,
    features: detectFeatures(raw, html),
    ...(embeds.length > 0 ? { embeds } : {}),
    renderVersion: RENDER_VERSION,
    renderMode: "edge-fallback",
  };
}

export { extractPlainText } from "./edge.ts";
export {
  extractProseEmbeds,
  type ProseEmbedRef,
  parseProseEmbedPlaceholders,
  replaceProseEmbedPlaceholders,
} from "./render/embeds.ts";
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
export { sanitizeRenderedHtml } from "./sanitize/sanitize.ts";
export { sanitizeSvg } from "./sanitize/sanitize-svg.ts";
export * from "./types.ts";
