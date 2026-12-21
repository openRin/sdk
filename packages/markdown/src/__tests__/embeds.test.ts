import { describe, expect, test } from "bun:test";
import { renderMarkdownEdgeSync, renderMarkdownWithHooks } from "../browser.ts";
import {
  extractProseEmbeds,
  parseProseEmbedPlaceholders,
  renderMarkdownEdgeFallback,
  replaceProseEmbedPlaceholders,
  sanitizeRenderedHtml,
} from "../edge.ts";

describe("generic prose embeds ([[type:key]])", () => {
  test("extracts standalone shortcodes while skipping fenced code blocks and inline text", () => {
    const md = [
      "# Title",
      "",
      "Inline [[download:ignored-inline]] stays literal.",
      "",
      "[[download:rin-cli]]",
      "",
      "```md",
      "[[poll:inside-fence]]",
      "```",
      "",
      "~~~markdown",
      "[[download:inside-tilde]]",
      "~~~",
      "",
      "[[poll:fav-theme]]",
    ].join("\n");

    expect(extractProseEmbeds(md)).toEqual([
      { type: "download", key: "rin-cli" },
      { type: "poll", key: "fav-theme" },
    ]);
  });

  test("compiles embeds into sanitized placeholders without polluting plainText", async () => {
    const md = ["Before", "", "[[download:rin-cli]]", "", "After"].join("\n");

    const syncRes = renderMarkdownEdgeSync(md);
    expect(syncRes.embeds).toEqual([{ type: "download", key: "rin-cli" }]);
    expect(syncRes.renderedHtml).toContain(
      '<div class="rin-embed" data-rin-embed="download" data-rin-embed-key="rin-cli"></div>',
    );
    expect(syncRes.plainText).toBe("Before After");

    const edgeRes = await renderMarkdownEdgeFallback(md);
    expect(edgeRes.embeds).toEqual([{ type: "download", key: "rin-cli" }]);
    expect(edgeRes.renderedHtml).toContain('data-rin-embed="download"');
    expect(edgeRes.renderedHtml).toContain('data-rin-embed-key="rin-cli"');
    expect(edgeRes.plainText).toBe("Before After");

    const hookedRes = await renderMarkdownWithHooks(md);
    expect(hookedRes.embeds).toEqual([{ type: "download", key: "rin-cli" }]);
    expect(hookedRes.renderedHtml).toContain(
      '<div class="rin-embed" data-rin-embed="download" data-rin-embed-key="rin-cli"></div>',
    );

    const sanitized = await sanitizeRenderedHtml(syncRes.renderedHtml);
    expect(sanitized).toContain('data-rin-embed="download"');
    expect(sanitized).toContain('data-rin-embed-key="rin-cli"');
  });

  test("omits embeds field when markdown has no embeds", () => {
    const res = renderMarkdownEdgeSync("# Plain post\n\nNo embeds here.");
    expect(res.embeds).toBeUndefined();
  });

  test("rejects malformed or XSS-like embed syntax", () => {
    const md = [
      '[[download:bad" onclick="alert(1)]]',
      "[[bad type:slug]]",
      "[[download:<script>]]",
      "[[UPPER:slug]]",
      "[[download:has space]]",
    ].join("\n");

    expect(extractProseEmbeds(md)).toEqual([]);
    const res = renderMarkdownEdgeSync(md);
    expect(res.renderedHtml).not.toContain("data-rin-embed=");
  });

  test("parses and replaces placeholders regardless of attribute order", () => {
    const html = [
      "<p>Start</p>",
      '<div class="rin-embed" data-rin-embed="download" data-rin-embed-key="alpha"></div>',
      '<div data-rin-embed-key="beta-1" data-rin-embed="poll" class="rin-embed">   </div>',
      '<div class="other">keep me</div>',
    ].join("");

    expect(parseProseEmbedPlaceholders(html)).toEqual([
      { type: "download", key: "alpha" },
      { type: "poll", key: "beta-1" },
    ]);

    const replaced = replaceProseEmbedPlaceholders(
      html,
      (ref, idx) => `<section data-idx="${idx}">${ref.type}:${ref.key}:$1</section>`,
    );
    expect(replaced).toBe(
      '<p>Start</p><section data-idx="0">download:alpha:$1</section><section data-idx="1">poll:beta-1:$1</section><div class="other">keep me</div>',
    );
  });
});
