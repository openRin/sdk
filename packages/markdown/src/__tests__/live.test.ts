import { describe, expect, test } from "bun:test";
import {
  decodeLiveCode,
  encodeLiveCode,
  MAX_LIVE_CODE_BYTES,
  MAX_LIVE_HEIGHT,
  MIN_LIVE_HEIGHT,
  parseLiveFenceInfo,
  RENDER_VERSION,
  renderMarkdownEdgeSync,
  renderMarkdownWithHooks,
  sanitizeRenderedHtml,
} from "../browser.ts";
import { renderMarkdownEdgeFallback } from "../edge.ts";
import { sanitizeRenderedHtmlRewriter } from "../sanitize/sanitize-rewriter.ts";

describe("parseLiveFenceInfo", () => {
  test("recognizes html live fences with optional metadata", () => {
    expect(parseLiveFenceInfo("html live")).toEqual({});
    expect(parseLiveFenceInfo("HTML LIVE")).toEqual({});
    expect(parseLiveFenceInfo('html live title="Piece Table" height="360"')).toEqual({
      title: "Piece Table",
      height: 360,
    });
    expect(parseLiveFenceInfo("html live title='Myers Diff' height=280")).toEqual({
      title: "Myers Diff",
      height: 280,
    });
  });

  test("clamps height bounds and truncates long titles", () => {
    expect(parseLiveFenceInfo("html live height=10")).toEqual({ height: MIN_LIVE_HEIGHT });
    expect(parseLiveFenceInfo("html live height=9999")).toEqual({ height: MAX_LIVE_HEIGHT });
    expect(parseLiveFenceInfo("html live height=0")).toEqual({});
    expect(parseLiveFenceInfo("html live height=abc")).toEqual({});
    const longTitle = "a".repeat(200);
    expect(parseLiveFenceInfo(`html live title="${longTitle}"`)?.title?.length).toBe(160);
  });

  test("returns null for plain html or unrelated languages", () => {
    expect(parseLiveFenceInfo("")).toBeNull();
    expect(parseLiveFenceInfo("html")).toBeNull();
    expect(parseLiveFenceInfo('html title="demo"')).toBeNull();
    expect(parseLiveFenceInfo("html-live")).toBeNull();
    expect(parseLiveFenceInfo("ts live")).toBeNull();
    expect(parseLiveFenceInfo("mermaid")).toBeNull();
  });
});

describe("encodeLiveCode / decodeLiveCode", () => {
  test("round-trips UTF-8 text including CJK and emoji", () => {
    const sample = '<div>你好世界 🚀 <script>console.log("hi")</script></div>';
    expect(decodeLiveCode(encodeLiveCode(sample))).toBe(sample);
  });
});

describe("html live markdown rendering", () => {
  const liveMd = [
    '```html live title="Demo Widget" height="320"',
    '<div id="app">Hello 你好</div>',
    "<script>document.getElementById('app').dataset.ready = '1';</script>",
    "```",
  ].join("\n");

  test("keeps RENDER_VERSION at 5 because html live is purely additive syntax", () => {
    expect(RENDER_VERSION).toBe(5);
  });

  test("renders live placeholder in trusted mode across all three pipelines", async () => {
    const syncRes = renderMarkdownEdgeSync(liveMd, { allowLiveBlocks: true });
    expect(syncRes.renderedHtml).toContain('data-rin-live="1"');
    expect(syncRes.renderedHtml).toContain('data-rin-live-title="Demo Widget"');
    expect(syncRes.renderedHtml).toContain('data-rin-live-height="320"');
    expect(syncRes.renderedHtml).toContain(
      '<figcaption class="rin-live-caption">Demo Widget</figcaption>',
    );
    expect(syncRes.renderedHtml).toContain('style="min-height: 320px"');
    expect(syncRes.features.hasLive).toBe(true);
    expect(syncRes.plainText).toContain("Demo Widget");
    expect(syncRes.plainText).not.toContain("dataset.ready");

    const codeMatch = /data-rin-live-code="([^"]+)"/.exec(syncRes.renderedHtml);
    expect(codeMatch?.[1]).toBeTruthy();
    expect(decodeLiveCode(codeMatch![1]!)).toContain("Hello 你好");

    const hookedRes = await renderMarkdownWithHooks(liveMd, {
      allowStyleBlocks: true,
      highlightCode: (code, lang) =>
        `<pre class="shiki" data-language="${lang}"><code>${code}</code></pre>`,
    });
    expect(hookedRes.renderedHtml).toContain('data-rin-live="1"');
    expect(hookedRes.renderedHtml).not.toContain('class="shiki"');
    expect(hookedRes.features.hasLive).toBe(true);

    if (typeof (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter === "function") {
      const edgeRes = await renderMarkdownEdgeFallback(liveMd, { allowStyleBlocks: true });
      expect(edgeRes.renderedHtml).toContain('data-rin-live="1"');
      expect(edgeRes.features.hasLive).toBe(true);
    }
  });

  test("degrades to plain html code block when untrusted or allowLiveBlocks is false", async () => {
    const syncRes = renderMarkdownEdgeSync(liveMd);
    expect(syncRes.renderedHtml).not.toContain("data-rin-live=");
    expect(syncRes.renderedHtml).toContain('data-language="html"');
    expect(syncRes.features.hasLive).toBeUndefined();

    const hookedRes = await renderMarkdownWithHooks(liveMd, {
      allowStyleBlocks: true,
      allowLiveBlocks: false,
    });
    expect(hookedRes.renderedHtml).not.toContain("data-rin-live=");
    expect(hookedRes.renderedHtml).toContain('data-language="html"');
    expect(hookedRes.features.hasLive).toBeUndefined();

    if (typeof (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter === "function") {
      const edgeRes = await renderMarkdownEdgeFallback(liveMd);
      expect(edgeRes.renderedHtml).not.toContain("data-rin-live=");
      expect(edgeRes.renderedHtml).toContain('data-language="html"');
      expect(edgeRes.features.hasLive).toBeUndefined();
    }
  });

  test("keeps plain html fence as syntax-highlighted code even when allowLiveBlocks is true", () => {
    const plainMd = "```html\n<div>Plain</div>\n```";
    const res = renderMarkdownEdgeSync(plainMd, { allowLiveBlocks: true });
    expect(res.renderedHtml).not.toContain("data-rin-live=");
    expect(res.renderedHtml).toContain('data-language="html"');
    expect(res.features.hasLive).toBeUndefined();
  });

  test("falls back to html code block when payload exceeds MAX_LIVE_CODE_BYTES", () => {
    const huge = "x".repeat(MAX_LIVE_CODE_BYTES + 1);
    const res = renderMarkdownEdgeSync(`\`\`\`html live\n${huge}\n\`\`\``, {
      allowLiveBlocks: true,
    });
    expect(res.renderedHtml).not.toContain("data-rin-live=");
    expect(res.renderedHtml).toContain('data-language="html"');
    expect(res.features.hasLive).toBeUndefined();
  });

  test("strips spoofed data-rin-live* attributes in both sanitizers when untrusted", async () => {
    const spoofed =
      '<figure class="rin-live" data-rin-live="1" data-rin-live-code="PGgxPnhzczwvaDE+" data-rin-live-title="Spoof" data-rin-live-height="300"><div class="rin-live-stage"></div></figure>';

    const pureOut = sanitizeRenderedHtml(spoofed);
    expect(pureOut).not.toContain("data-rin-live");

    const pureAllowed = sanitizeRenderedHtml(spoofed, { allowLiveBlocks: true });
    expect(pureAllowed).toContain('data-rin-live="1"');
    expect(pureAllowed).toContain('data-rin-live-code="PGgxPnhzczwvaDE+"');

    if (typeof (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter === "function") {
      const rewriterOut = await sanitizeRenderedHtmlRewriter(spoofed);
      expect(rewriterOut).not.toContain("data-rin-live");

      const rewriterAllowed = await sanitizeRenderedHtmlRewriter(spoofed, {
        allowLiveBlocks: true,
      });
      expect(rewriterAllowed).toContain('data-rin-live="1"');
    }
  });
});
