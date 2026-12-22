import { describe, expect, test } from "bun:test";
import { renderMarkdownEdgeSync, renderMarkdownWithHooks } from "../browser.ts";
import { renderMarkdownEdgeFallback, renderMarkdownRaw } from "../edge.ts";
import { sanitizeRenderedHtmlRewriter } from "../sanitize/sanitize-rewriter.ts";
import { RENDER_VERSION } from "../types.ts";

describe("GFM footnotes", () => {
  test("renders basic footnote reference and definition without creating CommonMark link refs", async () => {
    const md = ["Edge rendering is fast[^1].", "", "[^1]: Footnote explanation text."].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    const browser = await renderMarkdownWithHooks(md);
    const sync = renderMarkdownEdgeSync(md);
    const raw = renderMarkdownRaw(md);

    expect(RENDER_VERSION).toBe(5);
    expect(edge.renderVersion).toBe(5);
    expect(browser.renderVersion).toBe(5);
    expect(sync.renderVersion).toBe(5);

    for (const html of [edge.renderedHtml, browser.renderedHtml, sync.renderedHtml, raw]) {
      expect(html).not.toContain('href="footnote"');
      expect(html).not.toContain('href="Footnote"');
      expect(html).toContain(
        '<sup class="rin-footnote-ref"><a href="#fn-1" id="fnref-1" data-footnote-ref="">1</a></sup>',
      );
      expect(html).toContain('class="rin-footnotes"');
      expect(html).toContain("data-footnotes");
      expect(html).toContain('<li id="fn-1"><p>Footnote explanation text.');
      expect(html).toContain('href="#fnref-1"');
      expect(html).toContain('class="rin-footnote-backref"');
      expect(html).toContain('aria-label="Back to content"');
      expect(html).toContain("↩");
    }
  });

  test("handles multi-line definitions with inline markdown, links, code, and math", async () => {
    const md = [
      "See the proof[^proof].",
      "",
      "[^proof]: First line with **bold**, `code`, and [link](https://example.com).",
      "  Second line with $E = mc^2$.",
      "",
      "    Second paragraph in footnote.",
    ].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    expect(edge.renderedHtml).toContain("<strong>bold</strong>");
    expect(edge.renderedHtml).toContain("<code>code</code>");
    expect(edge.renderedHtml).toContain('<a href="https://example.com">link</a>');
    expect(edge.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">E = mc^2</span>',
    );
    expect(edge.renderedHtml).toContain("<p>Second paragraph in footnote.");

    const browser = await renderMarkdownWithHooks(md, {
      renderMath: (expr) => `<math><mi>${expr}</mi></math>`,
    });
    expect(browser.renderedHtml).toContain("<math><mi>E = mc^2</mi></math>");
    expect(browser.renderedHtml).toContain("<strong>bold</strong>");

    const sync = renderMarkdownEdgeSync(md);
    expect(sync.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">E = mc^2</span>',
    );
  });

  test("numbers sequentially in order of first reference and supports multiple references with backlinks", async () => {
    const md = [
      "First[^beta], second[^alpha], and first again[^beta], plus once more[^beta].",
      "",
      "[^alpha]: Alpha note.",
      "[^beta]: Beta note.",
      "[^unused]: Should be removed from body and omitted from section.",
    ].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    const html = edge.renderedHtml;

    expect(html).toContain('href="#fn-1" id="fnref-1"');
    expect(html).toContain('href="#fn-2" id="fnref-2"');
    expect(html).toContain('href="#fn-1" id="fnref-1-2"');
    expect(html).toContain('href="#fn-1" id="fnref-1-3"');
    expect(html).toContain('id="fn-1"><p>Beta note.');
    expect(html).toContain('id="fn-2"><p>Alpha note.');
    expect(html).toContain('href="#fnref-1" class="rin-footnote-backref"');
    expect(html).toContain('href="#fnref-1-2" class="rin-footnote-backref"');
    expect(html).toContain('href="#fnref-1-3" class="rin-footnote-backref"');
    expect(html).toContain(">↩</a>");
    expect(html).toContain(">↩²</a>");
    expect(html).toContain(">↩³</a>");
    expect(html).not.toContain("Should be removed from body");
    expect(html).not.toContain("[^unused]");
  });

  test("supports CJK, hyphenated, and underscored labels", async () => {
    const md = [
      "中文注释[^注解-一] 和下划线[^note_2]。",
      "",
      "[^注解-一]: 这是中文脚注内容。",
      "[^note_2]: Underscored label note.",
    ].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    expect(edge.renderedHtml).toContain('href="#fn-1" id="fnref-1"');
    expect(edge.renderedHtml).toContain('href="#fn-2" id="fnref-2"');
    expect(edge.renderedHtml).toContain("这是中文脚注内容。");
    expect(edge.renderedHtml).toContain("Underscored label note.");
  });

  test("leaves undefined references literal and ignores code blocks and inline code spans", async () => {
    const md = [
      "Keep [^missing] literal and keep `[^1]` inside inline code.",
      "Double tick `` `[^1]` `` and real ref[^1].",
      "",
      "```md",
      "Fenced ref [^1]",
      "[^fenced]: Not a real definition.",
      "```",
      "",
      "~~~txt",
      "Tilde fenced [^1]",
      "~~~",
      "",
      "    Indented code [^1]",
      "",
      "Check [^fenced] too.",
      "",
      "[^1]: Real footnote.",
    ].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    const html = edge.renderedHtml;

    expect(html).toContain("[^missing]");
    expect(html).toContain("<code>[^1]</code>");
    expect(html).toContain("<code>`[^1]`</code>");
    expect(html).toContain("Fenced ref [^1]");
    expect(html).toContain("Not a real definition.");
    expect(html).toContain("Tilde fenced [^1]");
    expect(html).toContain("Indented code [^1]");
    expect(html).toContain("[^fenced]");
    expect(html).toContain('<sup class="rin-footnote-ref"><a href="#fn-1" id="fnref-1"');
    expect(html).not.toContain('id="fn-2"');
  });

  test("survives sanitizeRenderedHtmlRewriter without stripping footnote markup or polluting TOC", async () => {
    const md = [
      "# Heading One",
      "",
      "Body text[^1].",
      "",
      "## Heading Two",
      "",
      "More text.",
      "",
      "[^1]: Footnote with [safe link](https://example.com) and <script>alert(1)</script>.",
    ].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    expect(edge.toc).toEqual([
      { id: "heading-one", text: "Heading One", depth: 1 },
      { id: "heading-two", text: "Heading Two", depth: 2 },
    ]);
    expect(edge.renderedHtml).not.toContain('<h2 id="footnotes');
    expect(edge.renderedHtml).not.toContain("<script");
    expect(edge.renderedHtml).toContain('<section class="rin-footnotes"');

    const raw = renderMarkdownRaw(md);
    const sanitized = await sanitizeRenderedHtmlRewriter(raw);
    expect(sanitized).toContain('<sup class="rin-footnote-ref">');
    expect(sanitized).toContain('data-footnote-ref=""');
    expect(sanitized).toContain('<section class="rin-footnotes" data-footnotes="">');
    expect(sanitized).toContain('data-footnote-backref=""');
    expect(sanitized).toContain('aria-label="Back to content"');
    expect(sanitized).toContain('<li id="fn-1">');
    expect(sanitized).not.toContain("<script");
  });

  test("skips escaped refs and inline link syntax shaped like footnotes", async () => {
    const md = [
      "Escaped \\[^1], link [^1](https://example.com), real[^1].",
      "",
      "[^1]: Footnote text.",
    ].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    expect(edge.renderedHtml).toContain("[^1]");
    expect(edge.renderedHtml).toContain('<a href="https://example.com">^1</a>');
    expect(edge.renderedHtml).toContain('id="fnref-1"');
    expect(edge.renderedHtml).not.toContain('id="fnref-1-2"');
  });
});
