import { describe, expect, test } from "bun:test";
import { renderSiteFooterHtml } from "../index.ts";

describe("renderSiteFooterHtml", () => {
  test("returns empty string for empty or whitespace-only input", () => {
    expect(renderSiteFooterHtml("")).toBe("");
    expect(renderSiteFooterHtml("   \n\t  ")).toBe("");
  });

  test("passes raw HTML containing style, script, svg, and div verbatim", () => {
    const rawHtml = [
      "<style>.custom-footer { color: #18181b; }</style>",
      '<div class="custom-footer">',
      '  <svg viewBox="0 0 24 24"><path d="M12 2L2 22h20z" /></svg>',
      "  <span>Custom Footer</span>",
      "</div>",
      "<script>window.__footerReady = true;</script>",
    ].join("\n");

    expect(renderSiteFooterHtml(rawHtml)).toBe(rawHtml);
    expect(renderSiteFooterHtml("<style>body{color:red}</style>")).toBe(
      "<style>body{color:red}</style>",
    );
    expect(renderSiteFooterHtml("<script>console.log(1)</script>")).toBe(
      "<script>console.log(1)</script>",
    );
    expect(
      renderSiteFooterHtml('<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>'),
    ).toBe('<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');
    expect(renderSiteFooterHtml("<div>Hello</div>")).toBe("<div>Hello</div>");
  });

  test("renders Markdown links, bold, italic, inline code, breaks, and paragraphs cleanly", () => {
    expect(
      renderSiteFooterHtml(
        "[ICP](https://beian.miit.gov.cn/) · **Powered by [Rin](https://example.com/a*b*c?x=1&y=2)**",
      ),
    ).toBe(
      '<p><a href="https://beian.miit.gov.cn/">ICP</a> · <strong>Powered by <a href="https://example.com/a*b*c?x=1&amp;y=2">Rin</a></strong></p>',
    );

    expect(
      renderSiteFooterHtml(
        "Line 1 with *italic* & `**code** <tag>`\nLine 2: [About](/about) · [HTTP](http://example.org) · [Mail](mailto:hi@example.com)\n\nSecond paragraph 2 < 3 & 4 > 1",
      ),
    ).toBe(
      '<p>Line 1 with <em>italic</em> &amp; <code>**code** &lt;tag&gt;</code><br>Line 2: <a href="/about">About</a> · <a href="http://example.org">HTTP</a> · <a href="mailto:hi@example.com">Mail</a></p>\n<p>Second paragraph 2 &lt; 3 &amp; 4 &gt; 1</p>',
    );
  });

  test("does not turn unsafe link schemes into anchor tags", () => {
    expect(renderSiteFooterHtml("[Click](javascript:alert(1)) [Proto](//evil.test)")).toBe(
      "<p>[Click](javascript:alert(1)) [Proto](//evil.test)</p>",
    );
  });
});
