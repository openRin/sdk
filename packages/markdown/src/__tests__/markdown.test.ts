import { describe, expect, test } from "bun:test";
import {
  renderMarkdownEdgeSync,
  renderMarkdownWithHooks,
  sanitizeRenderedHtml as sanitizeRenderedHtmlBrowser,
} from "../browser.ts";
import {
  extractImagesFromMarkdown,
  extractPlainText,
  joinMarkdownBlocks,
  parseImageFragmentDimensions,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
  splitMarkdownBlocks,
} from "../edge.ts";
import { sanitizeRenderedHtmlRewriter } from "../sanitize/sanitize-rewriter.ts";

describe("@openrin/markdown", () => {
  test("strips dangerous tags, event handlers, and javascript URIs", async () => {
    const dirty = `
      <p onclick="alert(1)">Hello</p>
      <script>alert("xss")</script>
      <iframe src="javascript:alert(1)"></iframe>
      <iframe src="data:text/html,<script>alert(1)</script>"></iframe>
      <iframe src="vbscript:msgbox(1)"></iframe>
      <a href="java&#x09;script:alert(1)">Click</a>
      <a href="https://rin.example" target="_blank">Safe</a>
      <img src="x" onerror="fetch('/steal')" />
      <img src="data:image/svg+xml;base64,PHN2Zz4=" />
      <img src="data:image/png;base64,iVBORw0KGgo=" alt="ok" />
    `;
    const clean = await sanitizeRenderedHtml(dirty);

    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("onerror");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("image/svg+xml");
    expect(clean).toContain(
      '<a href="https://rin.example" target="_blank" rel="noopener noreferrer">Safe</a>',
    );
    expect(clean).toContain('src="data:image/png;base64,iVBORw0KGgo="');
  });

  test("preserves safe SVG geometry while stripping foreignObject and onload", async () => {
    const svg = `
      <svg viewBox="0 0 100 100" onload="alert(1)">
        <foreignObject><body onload="alert(2)">xss</body></foreignObject>
        <path d="M0 0 L10 10" stroke="#111" onclick="evil()"></path>
      </svg>
    `;
    const clean = await sanitizeRenderedHtml(svg);

    expect(clean).toContain("<svg");
    expect(clean).toContain('<path d="M0 0 L10 10" stroke="#111">');
    expect(clean).not.toContain("foreignObject");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("onclick");
  });

  test("edge fallback compiles GFM, extracts TOC with deduplicated IDs, and extracts plain text", async () => {
    const md = [
      "# Intro",
      "",
      "Hello **world** with `code`.",
      "",
      "## Section",
      "",
      "## Section",
      "",
      "| A | B |",
      "| - | - |",
      "| 1 | 2 |",
    ].join("\n");

    const compiled = await renderMarkdownEdgeFallback(md);
    expect(compiled.renderMode).toBe("edge-fallback");
    expect(compiled.toc).toEqual([
      { id: "intro", text: "Intro", depth: 1 },
      { id: "section", text: "Section", depth: 2 },
      { id: "section-2", text: "Section", depth: 2 },
    ]);
    expect(compiled.renderedHtml).toContain('<h2 id="section-2">Section</h2>');
    expect(compiled.renderedHtml).toContain("<table>");
    expect(compiled.plainText).toContain("Hello world with code.");
    expect(extractPlainText("<p>Hi &amp; Bye</p>")).toBe("Hi & Bye");
  });

  test("transforms GitHub-style callouts and preserves regular blockquotes", async () => {
    const md = [
      "> [!NOTE]",
      "> Helpful **note** with `code`.",
      "",
      "> [!TIP] Pro Tip",
      "> Line one",
      "> Line two",
      "",
      "> [!IMPORTANT]",
      "> Key detail.",
      "",
      "> [!WARNING]",
      "> Be careful.",
      "",
      "> [!CAUTION]",
      "> Danger zone.",
      "",
      "> Just a normal quote.",
    ].join("\n");

    const compiled = await renderMarkdownEdgeFallback(md);
    expect(compiled.renderedHtml).toContain('data-callout="note"');
    expect(compiled.renderedHtml).toContain("<span>Note</span>");
    expect(compiled.renderedHtml).toContain("<strong>note</strong>");
    expect(compiled.renderedHtml).toContain('data-callout="tip"');
    expect(compiled.renderedHtml).toContain("<span>Pro Tip</span>");
    expect(compiled.renderedHtml).toContain('data-callout="important"');
    expect(compiled.renderedHtml).toContain('class="rin-callout-icon"');
    expect(compiled.renderedHtml).toContain('viewBox="0 0 16 16"');
    expect(compiled.renderedHtml).toContain('fill="currentColor"');
    expect(compiled.renderedHtml).toContain(
      "M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Z",
    );
    expect(compiled.renderedHtml).toContain('data-callout="warning"');
    expect(compiled.renderedHtml).toContain('data-callout="caution"');
    expect(compiled.renderedHtml).toContain('viewBox="0 0 24 24"');
    expect(compiled.renderedHtml).toContain('stroke-linecap="round"');
    expect(compiled.renderedHtml).toContain('stroke-linejoin="round"');
    expect(compiled.renderedHtml).toMatch(/<path\b[^>]*\/>/);
    expect(compiled.renderedHtml).not.toMatch(/<path\b[^>]*[^/]><path\b/);
    expect(compiled.renderedHtml).toContain(
      "<blockquote>\n<p>Just a normal quote.</p>\n</blockquote>",
    );
  });

  test("transforms callouts with inline formatting in custom title and sanitizes unsafe tags", async () => {
    const md = [
      "> [!important] 📥 **资源下载**",
      "> 正文内容",
      "",
      "> [!note] Safe <script>alert(1)</script> Title",
      "> Body",
    ].join("\n");

    const compiled = await renderMarkdownEdgeFallback(md);
    expect(compiled.renderedHtml).toContain('data-callout="important"');
    expect(compiled.renderedHtml).toContain("<strong>资源下载</strong>");
    expect(compiled.renderedHtml).not.toContain("[!important]");
    expect(compiled.renderedHtml).toContain('data-callout="note"');
    expect(compiled.renderedHtml).not.toContain("<script");
    expect(compiled.renderedHtml).not.toContain("alert(1)");
  });

  test("edge fallback highlights code blocks safely across languages", async () => {
    const md = [
      "```ts",
      'const msg = "<script>alert(1)</script>"; // comment',
      "```",
      "",
      "```diff",
      "+added line",
      "-removed line",
      "```",
      "",
      "```json",
      '{"ok": true, "count": 42}',
      "```",
    ].join("\n");

    const compiled = await renderMarkdownEdgeFallback(md);
    expect(compiled.renderedHtml).toContain('class="rin-code" data-language="ts"');
    expect(compiled.renderedHtml).toContain('class="rin-tok-keyword">const</span>');
    expect(compiled.renderedHtml).toContain('class="rin-tok-comment">// comment</span>');
    expect(compiled.renderedHtml).not.toContain("<script>alert(1)</script>");
    expect(compiled.renderedHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(compiled.renderedHtml).toContain('class="rin-tok-added">+added line</span>');
    expect(compiled.renderedHtml).toContain('class="rin-tok-deleted">-removed line</span>');
    expect(compiled.renderedHtml).toContain('class="rin-tok-number">42</span>');
  });

  test("browser pipeline executes mermaid, highlightCode, and math hooks while ignoring $ inside code", async () => {
    const md = [
      "Inline `$HOME` stays literal, while $E = mc^2$ renders.",
      "",
      "```ts",
      "const price = '$100';",
      "```",
      "",
      "```mermaid",
      "graph TD;",
      "A-->B;",
      "```",
    ].join("\n");

    const result = await renderMarkdownWithHooks(md, {
      renderMath: (expr, display) => `<span class="katex" data-display="${display}">${expr}</span>`,
      highlightCode: (code, lang) =>
        `<pre class="shiki" data-language="${lang}" style="--shiki-light:#24292e;--shiki-dark:#e1e4e8"><code>${code}</code></pre>`,
      renderMermaid: () => '<svg viewBox="0 0 10 10"><rect width="10" height="10" /></svg>',
    });

    expect(result.renderMode).toBe("edge-fallback");
    expect(result.features.hasMermaid).toBe(true);
    expect(result.features.hasMath).toBe(true);
    expect(result.features.hasCode).toBe(true);
    expect(result.renderedHtml).toContain("<code>$HOME</code>");
    expect(result.renderedHtml).toContain(
      '<span class="katex" data-display="false">E = mc^2</span>',
    );
    expect(result.renderedHtml).toContain("--shiki-dark: #e1e4e8");
    expect(result.renderedHtml).toContain("<svg");
  });

  test("splitMarkdownBlocks preserves fenced code and display math blocks, and extractImagesFromMarkdown deduplicates", () => {
    const md = [
      "# Title",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "$$",
      "x = 1",
      "",
      "y = 2",
      "$$",
      "",
      '![one](/blob/a.png) and ![dup](/blob/a.png) and ![two](<https://cdn.example/b.webp> "pic")',
      '<img src="https://cdn.example/c.jpg" alt="c" />',
    ].join("\n");

    const blocks = splitMarkdownBlocks(md);
    expect(blocks).toHaveLength(4);
    expect(blocks[1]).toContain("const a = 1;\n\nconst b = 2;");
    expect(blocks[2]).toContain("x = 1\n\ny = 2");
    expect(joinMarkdownBlocks(blocks)).toContain("# Title\n\n```ts");

    expect(extractImagesFromMarkdown(md)).toEqual([
      "/blob/a.png",
      "https://cdn.example/b.webp",
      "https://cdn.example/c.jpg",
    ]);
  });

  test("allows arbitrary http(s)/relative iframes, supports sandbox-isolated srcdoc, enables breaks, and strips pre code from plainText", async () => {
    const cleanCustom = await sanitizeRenderedHtml(
      '<iframe src="https://demo.custom-site.example/embed?a=1&amp;b=2" allowfullscreen><script>alert(1)</script></iframe>',
    );
    expect(cleanCustom).toContain('<iframe src="https://demo.custom-site.example/embed?a=1&b=2"');
    expect(cleanCustom).toContain('loading="lazy"');
    expect(cleanCustom).toContain('referrerpolicy="strict-origin-when-cross-origin"');
    expect(cleanCustom).not.toContain("<script");
    expect(await sanitizeRenderedHtml(cleanCustom)).toBe(cleanCustom);

    const cleanBili = await sanitizeRenderedHtml(
      '<iframe src="//player.bilibili.com/player.html?bvid=BV1xx&amp;p=1" referrerpolicy="no-referrer" loading="eager" onload="alert(1)"></iframe>',
    );
    expect(cleanBili).toContain('src="https://player.bilibili.com/player.html?bvid=BV1xx&p=1"');
    expect(cleanBili).toContain('referrerpolicy="no-referrer"');
    expect(cleanBili).toContain('loading="eager"');
    expect(cleanBili).not.toContain("onload");

    const cleanRelative = await sanitizeRenderedHtml('<iframe src="/demos/widget.html"></iframe>');
    expect(cleanRelative).toContain('src="/demos/widget.html"');

    const cleanSrcdoc = await sanitizeRenderedHtml(
      '<iframe srcdoc="<p>Hello &amp; Hi</p><script>console.log(1)</script>" onload="alert(1)"></iframe>',
    );
    expect(cleanSrcdoc).toContain(
      'srcdoc="&lt;p&gt;Hello &amp; Hi&lt;/p&gt;&lt;script&gt;console.log(1)&lt;/script&gt;"',
    );
    expect(cleanSrcdoc).toContain('sandbox="allow-scripts"');
    expect(cleanSrcdoc).not.toContain("onload");
    expect(await sanitizeRenderedHtml(cleanSrcdoc)).toBe(cleanSrcdoc);

    const cleanSrcdocSandbox = await sanitizeRenderedHtml(
      '<iframe srcdoc="<p>Form</p>" sandbox="allow-scripts allow-same-origin allow-top-navigation allow-forms"></iframe>',
    );
    expect(cleanSrcdocSandbox).toContain('sandbox="allow-scripts allow-forms"');
    expect(cleanSrcdocSandbox).not.toContain("allow-same-origin");
    expect(cleanSrcdocSandbox).not.toContain("allow-top-navigation");

    const restrictiveSrcdoc = await sanitizeRenderedHtml(
      '<iframe srcdoc="<p>Locked</p>" sandbox=""></iframe>',
    );
    expect(restrictiveSrcdoc).toContain('sandbox=""');
    expect(restrictiveSrcdoc).not.toContain("allow-scripts");

    const sameOriginAttempt = await sanitizeRenderedHtml(
      '<iframe srcdoc="<p>Locked</p>" sandbox="allow-same-origin"></iframe>',
    );
    expect(sameOriginAttempt).toContain('sandbox=""');

    const adjacent = await sanitizeRenderedHtml(
      '<iframe src="https://a.example"></iframe><p>between</p><iframe src="https://b.example"></iframe>',
    );
    expect(adjacent).toContain("<p>between</p>");
    expect(adjacent).toContain('src="https://a.example/"');
    expect(adjacent).toContain('src="https://b.example/"');

    const cleanVideo = await sanitizeRenderedHtml(
      '<video controls src="/blob/demo.mp4" onerror="alert(1)"><source src="/blob/demo.mp4" type="video/mp4" /></video>',
    );
    expect(cleanVideo).toContain("<video controls");
    expect(cleanVideo).toContain('<source src="/blob/demo.mp4" type="video/mp4" />');
    expect(cleanVideo).not.toContain("onerror");

    const compiled = await renderMarkdownEdgeFallback(
      "Line one\nLine two\n\n```ts\nconst secret = 1;\n```",
    );
    expect(compiled.renderedHtml).toContain("Line one<br>Line two");
    expect(compiled.plainText).toBe("Line one Line two");
  });

  test("highlights env, powershell, and markdown fenced blocks", async () => {
    const envHtml = (await renderMarkdownEdgeFallback("```env\nAPI_KEY=secret\n```")).renderedHtml;
    expect(envHtml).toContain('data-language="env"');
    expect(envHtml).toContain("rin-tok-attr");

    const psHtml = (await renderMarkdownEdgeFallback("```powershell\n# comment\necho $HOME\n```"))
      .renderedHtml;
    expect(psHtml).toContain('data-language="powershell"');
    expect(psHtml).toContain("rin-tok-comment");
    expect(psHtml).toContain("rin-tok-type");

    const mdHtml = (
      await renderMarkdownEdgeFallback("```markdown\n# Title\n`code` [link](https://rin.org)\n```")
    ).renderedHtml;
    expect(mdHtml).toContain('data-language="markdown"');
    expect(mdHtml).toContain("rin-tok-keyword");
    expect(mdHtml).toContain("rin-tok-string");
    expect(mdHtml).toContain("rin-tok-fn");
  });

  test("HTMLRewriter sanitizer handles edge cases, Shiki styles, and large HTML fast", async () => {
    const edgeHtml = [
      "<!-- hidden comment --><SCRIPT>evil()</SCRIPT><style>body{display:none}</style>",
      '<p title="a > b" data-x="1">a < b and <span style="--shiki-light:#24292E;--shiki-dark:#E1E4E8">tok</span></p>',
      "<textarea>dropped</textarea><script>also-kept",
    ].join("");
    const clean = await sanitizeRenderedHtml(edgeHtml);
    expect(clean).not.toContain("hidden comment");
    expect(clean).not.toContain("evil()");
    expect(clean).not.toContain("display:none");
    expect(clean).not.toContain("dropped");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("also-kept");
    expect(clean).toContain('title="a > b"');
    expect(clean).toContain('data-x="1"');
    expect(clean).toContain('style="--shiki-light: #24292E; --shiki-dark: #E1E4E8"');

    const shikiLine =
      '<span class="line"><span style="color:#D73A49;--shiki-dark:#F97583">const</span><span style="color:#24292E;--shiki-dark:#E1E4E8"> x = 1;</span></span>\n';
    const bigHtml = `<pre class="shiki"><code>${shikiLine.repeat(1200)}</code></pre>`;
    const t0 = performance.now();
    const out = await sanitizeRenderedHtml(bigHtml);
    const elapsedMs = performance.now() - t0;
    expect(out).toContain("--shiki-dark: #F97583");
    expect(elapsedMs).toBeLessThan(20);
  });

  test("edge fallback and sync preview preserve inline and display math while ignoring $ inside code", async () => {
    const md = [
      "Inline `$HOME` stays code, while $a_1 + b_2 < c$ is preserved.",
      "",
      "$$",
      "\\int_0^1 x^2 dx",
      "$$",
      "",
      "```ts",
      "const cost = '$100 + $200';",
      "```",
    ].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    expect(edge.features.hasMath).toBe(true);
    expect(edge.renderedHtml).toContain("<code>$HOME</code>");
    expect(edge.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">a_1 + b_2 &lt; c</span>',
    );
    expect(edge.renderedHtml).toContain(
      '<div class="rin-math-block" data-rin-math="block">\\int_0^1 x^2 dx</div>',
    );
    expect(edge.renderedHtml).not.toContain("<em>");

    const sync = renderMarkdownEdgeSync(md);
    expect(sync.features.hasMath).toBe(true);
    expect(sync.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">a_1 + b_2 &lt; c</span>',
    );
    expect(sync.renderedHtml).toContain(
      '<div class="rin-math-block" data-rin-math="block">\\int_0^1 x^2 dx</div>',
    );

    const codeOnly = await renderMarkdownEdgeFallback("Price is `$50` and ```sh\necho $HOME\n```");
    expect(codeOnly.features.hasMath).toBe(false);
  });

  test("protects inline triple-backtick spans, raw HTML <code>, and tilde fences without swallowing math", async () => {
    const md = [
      "Intro mentioning ` ```html live ` and <code>```html live</code> and ```` ```mermaid ````.",
      "",
      "Inline math $E = mc^2$ and spaced math $ f(x) = \\sum_{i=1}^{n} w_i x_i $.",
      "",
      "Currency stays plain: $10/$20 and budget $50.",
      "",
      "Inline `$$a + b$$` stays code.",
      "",
      "$$",
      "\\begin{aligned}",
      "\\nabla \\cdot \\mathbf{E} &= \\frac{\\rho}{\\varepsilon_0} \\\\",
      "A &= \\begin{bmatrix} 1 & 0 & x \\\\ 0 & 1 & y \\\\ 0 & 0 & 1 \\end{bmatrix}",
      "\\end{aligned}",
      "$$",
      "",
      "~~~md",
      "$$ignored = 1$$ and $ignored = 2$",
      "~~~",
      "",
      "```ts",
      'const msg = "$notMath";',
      "```",
    ].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    expect(edge.features.hasMath).toBe(true);
    expect(edge.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">E = mc^2</span>',
    );
    expect(edge.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">f(x) = \\sum_{i=1}^{n} w_i x_i</span>',
    );
    expect(edge.renderedHtml).toContain("$10/$20");
    expect(edge.renderedHtml).toContain("$50");
    expect(edge.renderedHtml).toContain("<code>$$a + b$$</code>");
    expect(edge.renderedHtml).toContain(
      '<div class="rin-math-block" data-rin-math="block">\\begin{aligned}',
    );
    expect(edge.renderedHtml).toContain("\\\\");
    expect(edge.renderedHtml).not.toContain('data-rin-math="inline">ignored');
    expect(edge.renderedHtml).not.toContain('data-rin-math="block">ignored');
    expect(edge.renderedHtml).not.toContain('data-rin-math="inline">notMath');
  });

  test("preserves safe <button>, expanded inline CSS (without position), and SVG attributes while blocking XSS", async () => {
    const html = [
      '<button type="button" disabled class="cta" title="Run" aria-label="Run" onclick="alert(1)" formaction="https://evil.test" style="background: linear-gradient(90deg, #111, #333); border-radius: 8px; border-top-left-radius: 12px; box-shadow: 0 2px 8px rgba(0,0,0,0.2); display: flex; align-items: center; justify-content: center; gap: 8px; flex-direction: row; grid-template-columns: 1fr 1fr; font-family: monospace; letter-spacing: 0.05em; white-space: nowrap; text-transform: uppercase; cursor: pointer; overflow-x: auto; box-sizing: border-box; transition: opacity 0.2s; outline: none; object-fit: cover; aspect-ratio: 16 / 9; position: fixed; top: 0">Click</button>',
      '<div style="background: url(https://evil.test/track.png); color: red">bad-bg</div>',
      '<svg viewBox="0 0 24 24" focusable="false" overflow="visible" color="currentColor" x="0" y="0">',
      '<path d="M0 0h24v24H0z" fill-rule="evenodd" clip-rule="evenodd" fill-opacity="0.8" stroke-opacity="0.5" stroke-miterlimit="4" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="2 2" opacity="0.9"></path>',
      "</svg>",
    ].join("");

    for (const clean of [await sanitizeRenderedHtml(html), sanitizeRenderedHtmlBrowser(html)]) {
      expect(clean).toContain("<button");
      expect(clean).toContain('type="button"');
      expect(clean).toContain("disabled");
      expect(clean).toContain('class="cta"');
      expect(clean).toContain('title="Run"');
      expect(clean).toContain('aria-label="Run"');
      expect(clean).not.toContain("onclick");
      expect(clean).not.toContain("formaction");
      expect(clean).toContain("background: linear-gradient(90deg, #111, #333)");
      expect(clean).toContain("border-radius: 8px");
      expect(clean).toContain("border-top-left-radius: 12px");
      expect(clean).toContain("box-shadow: 0 2px 8px rgba(0,0,0,0.2)");
      expect(clean).toContain("align-items: center");
      expect(clean).toContain("justify-content: center");
      expect(clean).toContain("gap: 8px");
      expect(clean).toContain("grid-template-columns: 1fr 1fr");
      expect(clean).toContain("aspect-ratio: 16 / 9");
      expect(clean).not.toContain("position:");
      expect(clean).not.toContain("url(");
      expect(clean).toContain('fill-rule="evenodd"');
      expect(clean).toContain('clip-rule="evenodd"');
      expect(clean).toContain('fill-opacity="0.8"');
      expect(clean).toContain('stroke-opacity="0.5"');
      expect(clean).toContain('stroke-miterlimit="4"');
      expect(clean).toContain('focusable="false"');
      expect(clean).toContain('overflow="visible"');
    }
  });

  test("blocks <style> by default and safely allows sanitized <style> blocks when allowStyleBlocks: true", async () => {
    const richHtml = [
      '<style media="screen" onload="evil()" id="s1">',
      ".card > h3 { color: #111; background: linear-gradient(135deg, #fff, #eee); }",
      '@import url("https://evil.test/x.css");',
      ".x { width: expression(alert(1)); behavior: url(xss.htc); -moz-binding: url(x.xml); background: url(javascript:alert(1)); }",
      ".y { background: url(data:text/html,<script>alert(1)</script>); }",
      "</style>",
      '<style>.breakout { content: "</style><script>alert(1)</script>"; }</style>',
      "<form action='/steal'><script>alert(1)</script><object data='x'></object><embed src='x'><iframe src='javascript:alert(1)'></iframe><p onclick='bad()'>Hello</p></form>",
    ].join("");

    // Default mode (allowStyleBlocks: false) drops ALL <style> blocks
    for (const strictClean of [
      await sanitizeRenderedHtml(richHtml),
      sanitizeRenderedHtmlBrowser(richHtml),
    ]) {
      expect(strictClean).not.toContain("<style");
      expect(strictClean).not.toContain(".card > h3");
      expect(strictClean).not.toContain("<script");
      expect(strictClean).not.toContain("<form");
      expect(strictClean).not.toContain("<object");
      expect(strictClean).not.toContain("<embed");
      expect(strictClean).not.toContain("<iframe");
      expect(strictClean).not.toContain("onclick");
      expect(strictClean).toContain("<p>Hello</p>");
    }

    // Trusted article mode (allowStyleBlocks: true) keeps sanitized <style> blocks
    for (const articleClean of [
      await sanitizeRenderedHtml(richHtml, { allowStyleBlocks: true }),
      sanitizeRenderedHtmlBrowser(richHtml, { allowStyleBlocks: true }),
    ]) {
      expect(articleClean).toContain('<style media="screen">');
      expect(articleClean).toContain(
        ".card > h3 { color: #111; background: linear-gradient(135deg, #fff, #eee); }",
      );
      expect(articleClean).not.toContain("onload");
      expect(articleClean).not.toContain('id="s1"');
      expect(articleClean).not.toContain("@import");
      expect(articleClean).not.toContain("expression(");
      expect(articleClean).not.toContain("behavior:");
      expect(articleClean).not.toContain("-moz-binding");
      expect(articleClean).not.toContain("javascript:");
      expect(articleClean).not.toContain("data:text/html");
      expect(articleClean).not.toContain("<script");
      expect(articleClean).not.toContain("<form");
      expect(articleClean).not.toContain("<object");
      expect(articleClean).not.toContain("<embed");
      expect(articleClean).not.toContain("<iframe");
      expect(articleClean).not.toContain("onclick");
      expect(articleClean).toContain("<p>Hello</p>");
    }

    // CSS escape obfuscation inside <style> is rejected
    const obfuscated = "<style>body { width: expr\\65 ssion(alert(1)); }</style><p>Safe</p>";
    expect(await sanitizeRenderedHtml(obfuscated, { allowStyleBlocks: true })).not.toContain(
      "ssion",
    );
    expect(sanitizeRenderedHtmlBrowser(obfuscated, { allowStyleBlocks: true })).not.toContain(
      "ssion",
    );

    // Markdown renderers thread allowStyleBlocks and exclude CSS from plainText
    const md = "<style>.hero { color: crimson; }</style>\n\n# Hello\n\nBody text";
    const edgeDefault = await renderMarkdownEdgeFallback(md);
    expect(edgeDefault.renderedHtml).not.toContain("<style");

    const edgeAllowed = await renderMarkdownEdgeFallback(md, { allowStyleBlocks: true });
    expect(edgeAllowed.renderedHtml).toContain("<style>.hero { color: crimson; }</style>");
    expect(edgeAllowed.plainText).toBe("Hello Body text");

    const browserAllowed = await renderMarkdownWithHooks(md, { allowStyleBlocks: true });
    expect(browserAllowed.renderedHtml).toContain("<style>.hero { color: crimson; }</style>");
    expect(browserAllowed.plainText).toBe("Hello Body text");

    const syncAllowed = renderMarkdownEdgeSync(md, { allowStyleBlocks: true });
    expect(syncAllowed.renderedHtml).toContain("<style>.hero { color: crimson; }</style>");
    expect(syncAllowed.plainText).toBe("Hello Body text");
  });

  test("keeps RENDER_VERSION at 5 and preserves rich UI-mockup inline HTML + expanded safe CSS while blocking XSS", async () => {
    expect(RENDER_VERSION).toBe(5);

    const richUiMockup = [
      '<div style="display: inline-flex; flex-direction: column; align-items: center; justify-content: space-between; gap: 8px; align-self: stretch; justify-self: center; flex-basis: 120px; order: 2; grid-column: 1 / -1; grid-row: span 2; word-break: break-word; overflow-wrap: anywhere; text-overflow: ellipsis; text-indent: 1em; list-style: none; border-collapse: collapse; visibility: visible; pointer-events: none; user-select: none; position: fixed">',
      '<button type="button" onclick="alert(1)" style="background: #2da44e; color: #fff; border-radius: 6px; display: inline-flex; flex-direction: column; align-items: center; justify-content: space-between; gap: 8px; user-select: none;">Deploy</button>',
      '<span style="background: url(https://evil.test/x.png); color: red">url-blocked</span>',
      '<span style="width: expression(alert(1))">expr-blocked</span>',
      '<span style="behavior: url(xss.htc); -moz-binding: url(x.xml)">legacy-blocked</span>',
      "<script>alert('xss')</script>",
      "</div>",
    ].join("");

    const edgeCompiled = await renderMarkdownEdgeFallback(richUiMockup);
    const browserCompiled = await renderMarkdownWithHooks(richUiMockup);
    const syncCompiled = renderMarkdownEdgeSync(richUiMockup);

    expect(edgeCompiled.renderVersion).toBe(5);
    expect(browserCompiled.renderVersion).toBe(5);
    expect(syncCompiled.renderVersion).toBe(5);

    const outputs = [
      await sanitizeRenderedHtml(richUiMockup),
      sanitizeRenderedHtmlBrowser(richUiMockup),
      edgeCompiled.renderedHtml,
      browserCompiled.renderedHtml,
      syncCompiled.renderedHtml,
    ];

    for (const out of outputs) {
      expect(out).toContain("background: #2da44e");
      expect(out).toContain("color: #fff");
      expect(out).toContain("border-radius: 6px");
      expect(out).toContain("display: inline-flex");
      expect(out).toContain("flex-direction: column");
      expect(out).toContain("align-items: center");
      expect(out).toContain("justify-content: space-between");
      expect(out).toContain("gap: 8px");
      expect(out).toContain("user-select: none");
      expect(out).toContain("pointer-events: none");
      expect(out).toContain("word-break: break-word");
      expect(out).toContain("overflow-wrap: anywhere");
      expect(out).toContain("text-overflow: ellipsis");
      expect(out).toContain("align-self: stretch");
      expect(out).toContain("justify-self: center");
      expect(out).toContain("flex-basis: 120px");
      expect(out).toContain("order: 2");
      expect(out).toContain("grid-column: 1 / -1");
      expect(out).toContain("grid-row: span 2");
      expect(out).toContain("list-style: none");
      expect(out).toContain("border-collapse: collapse");
      expect(out).toContain("text-indent: 1em");
      expect(out).toContain("visibility: visible");

      expect(out).not.toContain("<script");
      expect(out).not.toContain("onclick");
      expect(out).not.toContain("url(");
      expect(out).not.toContain("expression(");
      expect(out).not.toContain("behavior:");
      expect(out).not.toContain("-moz-binding");
      expect(out).not.toContain("position:");
    }
  });

  test("parses and renders image hash fragment dimensions safely across edge, browser, and sync renderers (#635)", async () => {
    expect(parseImageFragmentDimensions("https://cdn.example/a.svg#&width=48&height=48")).toEqual({
      width: 48,
      height: 48,
    });
    expect(parseImageFragmentDimensions("https://cdn.example/b.png#width=200")).toEqual({
      width: 200,
    });
    expect(
      parseImageFragmentDimensions(
        "/blob/pic.webp#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj&width=150&height=150",
      ),
    ).toEqual({
      width: 150,
      height: 150,
    });
    expect(parseImageFragmentDimensions("https://cdn.example/max.png#width=1&height=8192")).toEqual(
      { width: 1, height: 8192 },
    );
    expect(parseImageFragmentDimensions("https://cdn.example/bad.png#width=0&height=-10")).toEqual(
      {},
    );
    expect(
      parseImageFragmentDimensions("https://cdn.example/bad.png#width=8193&height=48.5"),
    ).toEqual({});
    expect(
      parseImageFragmentDimensions(
        'https://cdn.example/xss.png#width=48" onerror="alert(1)&height=48px',
      ),
    ).toEqual({});
    expect(
      parseImageFragmentDimensions("https://cdn.example/xss.png#width=48%22%20onload%3Dalert(1)"),
    ).toEqual({});

    const md = [
      "![logo](https://img.example/logo.svg#&width=48&height=48)",
      "",
      "![banner](https://img.example/banner.png#width=200)",
      "",
      "![blur](/blob/pic.webp#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj&width=150&height=150)",
      "",
      '![bad](https://img.example/bad.png#width=0&height=99999&width=48"onerror=alert(1))',
      "",
      "![xss](javascript:alert(1)#width=48&height=48)",
    ].join("\n");

    const edgeOut = (await renderMarkdownEdgeFallback(md)).renderedHtml;
    const browserOut = (await renderMarkdownWithHooks(md)).renderedHtml;
    const syncOut = renderMarkdownEdgeSync(md).renderedHtml;

    for (const html of [edgeOut, browserOut, syncOut]) {
      expect(html).toMatch(
        /<img src="https:\/\/img\.example\/logo\.svg#&(?:amp;)?width=48&(?:amp;)?height=48" alt="logo" width="48" height="48"\s*\/?>/,
      );
      expect(html).toMatch(
        /<img src="https:\/\/img\.example\/banner\.png#width=200" alt="banner" width="200"\s*\/?>/,
      );
      expect(html).toMatch(
        /<img src="\/blob\/pic\.webp#blurhash=LEHV6nWB2yk8pyo0adR\*\.7kCMdnj&(?:amp;)?width=150&(?:amp;)?height=150" alt="blur" width="150" height="150"\s*\/?>/,
      );
      expect(html).toMatch(/<img src="https:\/\/img\.example\/bad\.png#[^"]*" alt="bad"\s*\/?>/);
      expect(html).not.toContain('width="0"');
      expect(html).not.toContain('height="99999"');
      expect(html).not.toMatch(/\sonerror=/i);
      expect(html).not.toContain("javascript:");
    }
  });

  test("supports symmetric space-padded inline LaTeX in CJK prose without mis-pairing or breaking currency", async () => {
    const cjkMath =
      "子 View 测得宽度 $ \\mathrm{childWidth} = W - \\mathrm{margin} $，居中位移是 $ (W - \\mathrm{childWidth}) / 2 = \\mathrm{margin}/2 $，再加上 $ \\mathrm{lp.leftMargin} $，$ \\mathrm{childLeft} $ 就成了 $ 1.5 \\cdot \\mathrm{margin} $。";

    const expectedExprs = [
      "\\mathrm{childWidth} = W - \\mathrm{margin}",
      "(W - \\mathrm{childWidth}) / 2 = \\mathrm{margin}/2",
      "\\mathrm{lp.leftMargin}",
      "\\mathrm{childLeft}",
      "1.5 \\cdot \\mathrm{margin}",
    ];

    const edge = await renderMarkdownEdgeFallback(cjkMath);
    const sync = renderMarkdownEdgeSync(cjkMath);
    const browser = await renderMarkdownWithHooks(cjkMath, {
      renderMath: (expr) => `<span class="katex">${expr}</span>`,
    });

    expect(edge.features.hasMath).toBe(true);
    expect(sync.features.hasMath).toBe(true);
    expect(browser.features.hasMath).toBe(true);

    for (const compiled of [edge, sync]) {
      for (const expr of expectedExprs) {
        expect(compiled.renderedHtml).toContain(
          `<span class="rin-math-inline" data-rin-math="inline">${expr}</span>`,
        );
      }
      expect(compiled.renderedHtml).not.toContain('data-rin-math="inline">，');
      expect(compiled.renderedHtml).not.toContain('data-rin-math="inline">,');
    }
    for (const expr of expectedExprs) {
      expect(browser.renderedHtml).toContain(`<span class="katex">${expr}</span>`);
    }

    const mixed = await renderMarkdownEdgeFallback(
      "Single $ n $, tight $E = mc^2$, escaped \\$100$, and paid $5 and $x = 1$.",
    );
    expect(mixed.features.hasMath).toBe(true);
    expect(mixed.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">n</span>',
    );
    expect(mixed.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">E = mc^2</span>',
    );
    expect(mixed.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">x = 1</span>',
    );
    expect(mixed.renderedHtml).not.toContain('data-rin-math="inline">5 and');
    expect(mixed.renderedHtml).not.toContain('data-rin-math="inline">100');

    const currencyCases = [
      "It costs $5 and $10.",
      "Rate is $10/$20.",
      "About $ 5 and $ 10 or $ 50 USD $",
      "Punctuation only $ ， $",
      "Comma only $ , $",
    ];
    for (const text of currencyCases) {
      const out = await renderMarkdownEdgeFallback(text);
      expect(out.features.hasMath).toBe(false);
      expect(out.renderedHtml).not.toContain("data-rin-math=");
    }
  });

  test("gates inline CSS position values between untrusted and trusted HTML (openRin/Rin#786)", async () => {
    const cornerCard = [
      '<div style="position: relative; border: 1px solid #e5e7eb; overflow: hidden">',
      '<div style="position: absolute; top: 0; right: 0; background: #666">转载声明</div>',
      '<div style="position: sticky; top: 8px">sticky-bar</div>',
      '<div style="position: static">static-row</div>',
      '<div style="position: fixed; inset: 0">fixed-blocked</div>',
      '<div style="position: absolute !important">important-blocked</div>',
      '<script>alert(1)</script><span onclick="alert(2)">ok</span>',
      "</div>",
    ].join("");

    // Untrusted default: allow static/relative, strip absolute/sticky/fixed/!important
    const untrustedOutputs = [
      await sanitizeRenderedHtml(cornerCard),
      sanitizeRenderedHtmlBrowser(cornerCard),
      await sanitizeRenderedHtmlRewriter(cornerCard),
    ];
    for (const out of untrustedOutputs) {
      expect(out).toContain("position: relative");
      expect(out).toContain("position: static");
      expect(out).not.toContain("position: absolute");
      expect(out).not.toContain("position: sticky");
      expect(out).not.toContain("position: fixed");
      expect(out).not.toContain("!important");
      expect(out).not.toContain("<script>");
      expect(out).not.toContain("onclick=");
    }

    // Trusted mode ({ allowStyleBlocks: true }): allow relative/static/absolute/sticky, still block fixed/!important/XSS
    const trustedOutputs = [
      await sanitizeRenderedHtml(cornerCard, { allowStyleBlocks: true }),
      sanitizeRenderedHtmlBrowser(cornerCard, { allowStyleBlocks: true }),
      await sanitizeRenderedHtmlRewriter(cornerCard, { allowStyleBlocks: true }),
    ];
    for (const out of trustedOutputs) {
      expect(out).toContain("position: relative");
      expect(out).toContain("position: absolute; top: 0; right: 0");
      expect(out).toContain("position: sticky; top: 8px");
      expect(out).toContain("position: static");
      expect(out).not.toContain("position: fixed");
      expect(out).not.toContain("!important");
      expect(out).not.toContain("<script>");
      expect(out).not.toContain("onclick=");
    }
  });
});
