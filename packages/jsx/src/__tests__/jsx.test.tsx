/** @jsxImportSource @openrin/jsx */
import { describe, expect, test } from "bun:test";
import {
  cx,
  escapeHtml,
  escapeJsonForHtml,
  InlineScript,
  RawHtml,
  renderHtmlDocument,
} from "../index.ts";

describe("@openrin/jsx", () => {
  test("escapes text nodes and renders RawHtml without double-escaping", () => {
    const html = renderHtmlDocument(
      <div class={cx("a", false && "b", "c")} data-count={42} tabindex={0}>
        <span>{"<script>alert(1)</script>"}</span>
        <span>{123}</span>
        <RawHtml html="<p>trusted</p>" />
      </div>,
    );
    expect(html).toStartWith("<!doctype html>\n");
    expect(html).toContain('class="a c" data-count="42" tabindex="0"');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("<span>123</span>");
    expect(html).toContain("<p>trusted</p>");
  });

  test("escapeHtml handles zero-copy clean strings and edge cases", () => {
    const clean = "hello world 日本語 12345";
    expect(escapeHtml("")).toBe("");
    expect(escapeHtml(clean)).toBe(clean);
    expect(escapeHtml("<>&\"'")).toBe("&lt;&gt;&amp;&quot;&#39;");
    expect(escapeHtml("<start")).toBe("&lt;start");
    expect(escapeHtml("end>")).toBe("end&gt;");
    expect(escapeHtml("a\"b'c&d")).toBe("a&quot;b&#39;c&amp;d");
  });

  test("cx handles empty, falsy, single, and multiple class tokens", () => {
    expect(cx()).toBe("");
    expect(cx(false, null, undefined, "")).toBe("");
    expect(cx("only")).toBe("only");
    expect(cx("a", null, "b", false, undefined, "", "c")).toBe("a b c");
  });

  test("escapeJsonForHtml and InlineScript escape dangerous characters", () => {
    const encoded = escapeJsonForHtml({ html: "</script><tag>" });
    expect(encoded).not.toContain("</script>");
    const scriptHtml = renderHtmlDocument(<InlineScript code="console.log(1);" />);
    expect(scriptHtml).toContain('data-cfasync="false"');
    expect(scriptHtml).toContain("console.log(1);");
  });
});
