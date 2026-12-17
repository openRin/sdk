/** @jsxImportSource @openrin/jsx */
import { describe, expect, test } from "bun:test";
import { cx, escapeJsonForHtml, InlineScript, RawHtml, renderHtmlDocument } from "../index.ts";

describe("@openrin/jsx", () => {
  test("escapes text nodes and renders RawHtml without double-escaping", () => {
    const html = renderHtmlDocument(
      <div class={cx("a", false && "b", "c")}>
        <span>{"<script>alert(1)</script>"}</span>
        <RawHtml html="<p>trusted</p>" />
      </div>,
    );
    expect(html).toStartWith("<!doctype html>\n");
    expect(html).toContain('class="a c"');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("<p>trusted</p>");
  });

  test("escapeJsonForHtml and InlineScript escape dangerous characters", () => {
    const encoded = escapeJsonForHtml({ html: "</script><tag>" });
    expect(encoded).not.toContain("</script>");
    const scriptHtml = renderHtmlDocument(<InlineScript code="console.log(1);" />);
    expect(scriptHtml).toContain('data-cfasync="false"');
    expect(scriptHtml).toContain("console.log(1);");
  });
});
