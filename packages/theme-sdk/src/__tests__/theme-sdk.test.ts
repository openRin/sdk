import { describe, expect, test } from "bun:test";
import type { ThemeMetadata, ThemeSettingsSchema } from "@openrin/contracts";
import {
  cx,
  defineTheme,
  escapeJsonForHtml,
  InlineScript,
  InlineStyle,
  PageSlotFrame,
  RawHtml,
  RinEmptyState,
  renderHtmlDocument,
  resolveActiveTheme,
  resolveThemeSettings,
  toThemeMetadata,
} from "../index.ts";
import { jsx, raw } from "../jsx-runtime.ts";

describe("@openrin/theme-sdk", () => {
  test("defineTheme preserves metadata, assets and typed pages", () => {
    const metadata: ThemeMetadata = {
      id: "sample",
      name: "Sample",
      version: "1.0.0",
      description: "Sample theme",
      settingsSchema: [],
      builtInThemeToggle: true,
    };

    const theme = defineTheme({
      ...metadata,
      assets: { stylesheets: ["/sample.css"] },
      Layout: ({ children }) => children ?? null,
      pages: {
        Home: ({ model, slots }) => [model.total, slots.headerActions],
        Entry: ({ slots }) => [slots.entryMeta, slots.afterProse, slots.afterContent],
        Archive: ({ model }) => model.groups.length,
        Tags: ({ model }) => model.tags.length,
        TagDetail: ({ model }) => model.tagName,
        Moments: ({ model }) => model.moments.length,
        Friends: ({ slots }) => slots.friendApply,
        Search: ({ model, slots }) => [model.initialQuery, slots.searchIsland],
        NotFound: ({ render }) => render.pathname,
      },
    });
    expect(defineTheme(theme)).toBe(theme);
    expect(theme.assets?.stylesheets).toEqual(["/sample.css"]);
    expect(toThemeMetadata(theme)).toEqual(metadata);
  });

  test("resolveActiveTheme matches ID or falls back safely to first registered theme", () => {
    const themes: ThemeMetadata[] = [
      {
        id: "classic",
        name: "Classic",
        version: "1.0.0",
        description: "Classic",
        settingsSchema: [],
      },
      { id: "shiue", name: "Shiue", version: "1.0.0", description: "Masonry", settingsSchema: [] },
    ];

    expect(resolveActiveTheme(themes, "shiue").id).toBe("shiue");
    expect(resolveActiveTheme(themes, "missing").id).toBe("classic");
  });

  test("resolveThemeSettings applies schema defaults and validates select/number/boolean overrides", () => {
    const schema: ThemeSettingsSchema = [
      { key: "accentColor", label: "Accent", type: "color", defaultValue: "#18181b" },
      {
        key: "width",
        label: "Width",
        type: "select",
        defaultValue: "prose",
        options: [
          { label: "Prose", value: "prose" },
          { label: "Wide", value: "wide" },
        ],
      },
      { key: "showReadingTime", label: "Reading Time", type: "boolean", defaultValue: true },
    ];

    const resolved = resolveThemeSettings(schema, {
      accentColor: "#fc466b",
      width: "invalid-option",
      showReadingTime: false,
    });

    expect(resolved).toEqual({
      accentColor: "#fc466b",
      width: "prose",
      showReadingTime: false,
    });

    const sanitized = resolveThemeSettings(schema, {
      accentColor: "#111; } body { background: red",
    });
    expect(sanitized.accentColor).toBe("#18181b");
  });
});

describe("Hono SSR helpers", () => {
  test("jsx-runtime escapes untrusted text, handles void tags, boolean/aria attrs, style objects, and Fragment", () => {
    const node = jsx("div", {
      className: "card",
      disabled: true,
      "aria-hidden": true,
      style: { fontSize: "14px", backgroundColor: "red" },
      children: [
        jsx("img", { src: "/a.png", alt: "<hi>" }),
        jsx("span", { children: "<script>alert(1)</script>" }),
        raw("<b>trusted</b>"),
      ],
    });
    const html = renderHtmlDocument(node);
    expect(html).toContain(
      '<div class="card" disabled aria-hidden="true" style="font-size:14px;background-color:red">',
    );
    expect(html).toContain('<img src="/a.png" alt="&lt;hi&gt;"/>');
    expect(html).toContain("<span>&lt;script&gt;alert(1)&lt;/script&gt;</span>");
    expect(html).toContain("<b>trusted</b>");
  });

  test("cx joins classes in order and skips empty and disabled inputs", () => {
    expect(cx("base", false, "", null, "active", undefined)).toBe("base active");
    expect(cx()).toBe("");
  });

  test("escapeJsonForHtml prevents script breakouts and round-trips the original data", () => {
    const data = { text: "</script><>&\u2028\u2029" };
    const json = escapeJsonForHtml(data);
    expect(json).toBe('{"text":"\\u003c/script\\u003e\\u003c\\u003e\\u0026\\u2028\\u2029"}');
    expect(JSON.parse(json)).toEqual(data);
    expect(escapeJsonForHtml(undefined)).toBe("null");
  });

  test("InlineScript and InlineStyle preserve code verbatim", async () => {
    const code = 'if (x < 2 && y > 0) log("ok");';
    const css = '.card > span::before { content: "<&>"; }';
    expect(await renderHtmlDocument([InlineScript({ code }), InlineStyle({ css })])).toBe(
      `<!doctype html>\n<script data-cfasync="false">${code}</script><style>${css}</style>`,
    );
  });

  test("RawHtml preserves trusted markup and an existing doctype", async () => {
    const html = "<!DOCTYPE html>\n<html><body><strong>Rin</strong></body></html>";
    expect(await renderHtmlDocument(RawHtml({ html }))).toBe(html);
  });

  test("renderHtmlDocument adds a doctype and escapes untrusted text", () => {
    const text = "<script>bad()</script> &";
    const escaped = "&lt;script&gt;bad()&lt;/script&gt; &amp;";
    expect(renderHtmlDocument(text)).toBe(`<!doctype html>\n${escaped}`);
    expect(renderHtmlDocument(jsx("p", { children: text }))).toBe(
      `<!doctype html>\n<p>${escaped}</p>`,
    );
  });

  test("renderHtmlDocument renders nested children and distinguishes raw markup from text", () => {
    const body = jsx("body", { children: [["<text>"], RawHtml({ html: "<hr>" })] });
    expect(renderHtmlDocument(body)).toBe("<!doctype html>\n<body>&lt;text&gt;<hr></body>");
    expect(renderHtmlDocument("<text>")).toBe("<!doctype html>\n&lt;text&gt;");
  });

  test("RinEmptyState renders escaped text and an optional action", () => {
    const state = RinEmptyState({
      title: "No <posts>",
      description: "Try A & B",
      action: jsx("a", { href: "/", children: "Home" }),
    });
    const markup = renderHtmlDocument(state);
    expect(markup).toContain("rin-empty-state");
    expect(markup).toContain("No &lt;posts&gt;</h3>");
    expect(markup).toContain("Try A &amp; B</p>");
    expect(markup).toContain('<div class="rin-empty-action"><a href="/">Home</a></div>');

    const minimal = renderHtmlDocument(RinEmptyState({ title: "Empty" }));
    expect(minimal).toContain("Empty</h3></div>");
  });

  test("PageSlotFrame emits zero wrapper DOM when no layout slots exist and renders sidebars when populated", () => {
    const empty = renderHtmlDocument(
      PageSlotFrame({
        render: { origin: "https://example.com", pathname: "/" },
        children: jsx("p", { children: "Hello" }),
      }),
    );
    expect(empty).toBe("<!doctype html>\n<p>Hello</p>");

    const populated = renderHtmlDocument(
      PageSlotFrame({
        render: {
          origin: "https://example.com",
          pathname: "/",
          pageBeforeMain: jsx("div", { children: "Before" }),
          pageSidebarLeft: jsx("div", { children: "LeftAd" }),
          pageSidebarRight: jsx("div", { children: "RightAd" }),
          pageAfterMain: jsx("div", { children: "After" }),
        },
        children: jsx("p", { children: "Body" }),
      }),
    );
    expect(populated).toContain(
      'class="rin-slot-layout" data-has-left="true" data-has-right="true"',
    );
    expect(populated).toContain(
      '<aside class="rin-slot-sidebar rin-slot-sidebar--left"><div>LeftAd</div></aside>',
    );
    expect(populated).toContain(
      '<div class="rin-slot-before-main"><div>Before</div></div><p>Body</p><div class="rin-slot-after-main"><div>After</div></div>',
    );
    expect(populated).toContain(
      '<aside class="rin-slot-sidebar rin-slot-sidebar--right"><div>RightAd</div></aside>',
    );
  });
});
