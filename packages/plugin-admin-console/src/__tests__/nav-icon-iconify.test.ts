import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { buildSavedNavItem } from "../admin/nav-helpers.ts";
import {
  buildSvgFromIconifyJson,
  clearIconifyCaches,
  DEFAULT_SUGGESTED_ICONS,
  deriveActiveVariantName,
  fetchIconifyBatch,
  fetchIconifyIconPair,
  fetchIconifySvg,
  getIconifyPreviewUrl,
  ICONIFY_API_BASE,
  ICONIFY_API_HOSTS,
  searchIconifyIcons,
} from "../admin/nav-icon-iconify.ts";
import { BoundedLruCache, readResponseTextLimited } from "../admin/nav-icon-iconify-cache.ts";
import { sanitizeInlineSvg } from "../admin/nav-icon-iconify-svg.ts";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  clearIconifyCaches();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearIconifyCaches();
});

describe("deriveActiveVariantName", () => {
  test("derives filled/active variants across all 7 dual-state sets", () => {
    expect(deriveActiveVariantName("ri:home-4-line")).toBe("ri:home-4-fill");
    expect(deriveActiveVariantName("ri:home-4-fill")).toBeNull();

    expect(deriveActiveVariantName("mingcute:archive-line")).toBe("mingcute:archive-fill");
    expect(deriveActiveVariantName("mingcute:archive-fill")).toBeNull();

    expect(deriveActiveVariantName("ph:house")).toBe("ph:house-fill");
    expect(deriveActiveVariantName("ph:house-fill")).toBeNull();
    expect(deriveActiveVariantName("ph:house-bold")).toBeNull();
    expect(deriveActiveVariantName("ph:house-light")).toBeNull();
    expect(deriveActiveVariantName("ph:house-thin")).toBeNull();
    expect(deriveActiveVariantName("ph:house-duotone")).toBeNull();

    expect(deriveActiveVariantName("tabler:archive")).toBe("tabler:archive-filled");
    expect(deriveActiveVariantName("tabler:archive-filled")).toBeNull();

    expect(deriveActiveVariantName("heroicons:home")).toBe("heroicons:home-solid");
    expect(deriveActiveVariantName("heroicons:home-solid")).toBeNull();
    expect(deriveActiveVariantName("heroicons:home-16-solid")).toBeNull();
    expect(deriveActiveVariantName("heroicons:home-20-solid")).toBeNull();

    expect(deriveActiveVariantName("solar:home-2-linear")).toBe("solar:home-2-bold");
    expect(deriveActiveVariantName("solar:home-2-outline")).toBe("solar:home-2-bold");
    expect(deriveActiveVariantName("solar:home-2-bold")).toBeNull();

    expect(deriveActiveVariantName("material-symbols:home-outline")).toBe("material-symbols:home");
    expect(deriveActiveVariantName("material-symbols:home")).toBeNull();
  });

  test("returns null for outline-only sets like lucide and malformed names", () => {
    expect(deriveActiveVariantName("lucide:home")).toBeNull();
    expect(deriveActiveVariantName("simple-icons:github")).toBeNull();
    expect(deriveActiveVariantName("invalid-name")).toBeNull();
    expect(deriveActiveVariantName("")).toBeNull();
  });
});

describe("getIconifyPreviewUrl & API hosts", () => {
  test("exports official primary and backup hosts while keeping ICONIFY_API_BASE", () => {
    expect(ICONIFY_API_HOSTS).toEqual([
      "https://api.iconify.design",
      "https://api.simplesvg.com",
      "https://api.unisvg.com",
    ]);
    expect(ICONIFY_API_BASE).toBe("https://api.iconify.design");
  });

  test("includes contrast-safe default color for light & dark mode", () => {
    expect(getIconifyPreviewUrl("ri:home-4-line")).toBe(
      "https://api.iconify.design/ri/home-4-line.svg?width=20&height=20&color=%2371717a",
    );
    expect(getIconifyPreviewUrl("bad")).toBe("");
  });
});

describe("buildSvgFromIconifyJson", () => {
  test("resolves default and custom viewBox dimensions while preserving currentColor", () => {
    const basic = buildSvgFromIconifyJson({ body: '<path fill="currentColor" d="M1 1"/>' });
    expect(basic).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M1 1"/></svg>',
    );

    const custom = buildSvgFromIconifyJson(
      { body: '<path fill="currentColor" d="M2 2"/>', left: -2, top: 4, width: 32 },
      { width: 20, height: 16 },
    );
    expect(custom).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="-2 4 32 16"><path fill="currentColor" d="M2 2"/></svg>',
    );
  });

  test("rejects empty or unsafe bodies", () => {
    expect(buildSvgFromIconifyJson({ body: "   " })).toBeNull();
    expect(buildSvgFromIconifyJson({ body: "<script>alert(1)</script>" })).toBeNull();
    expect(buildSvgFromIconifyJson({ body: '<path onload="alert(1)" d="M0 0"/>' })).toBeNull();
    expect(
      buildSvgFromIconifyJson({
        body: "<foreignObject><div>xss</div></foreignObject>",
      }),
    ).toBeNull();
    expect(
      buildSvgFromIconifyJson({
        body: '<div><iframe srcdoc="<script>alert(1)</script>" sandbox="allow-scripts"></iframe></div>',
      }),
    ).toBeNull();

    const withUnsafeAnimateAndLink = buildSvgFromIconifyJson({
      body: '<animate attributeName="href" to="javascript:alert(1)"/><a href="javascript:alert(2)"><path fill="currentColor" d="M1 1"/></a>',
    });
    expect(withUnsafeAnimateAndLink).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><a><path fill="currentColor" d="M1 1"/></a></svg>',
    );

    const sanitizedCssEscape = sanitizeInlineSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.a{background:\\75 rl(https://evil.example/x.png)}</style><path style="fill:\\75 rl(https://evil.example/y.png)" d="M1 1"/></svg>',
    );
    expect(sanitizedCssEscape).toBeTruthy();
    expect(sanitizedCssEscape).not.toContain("evil.example");
    expect(
      sanitizeInlineSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><iframe srcdoc="x"></iframe></foreignObject></svg>',
      ),
    ).toBeNull();
  });
});

describe("searchIconifyIcons", () => {
  test("returns default suggested icons for empty query without fetching", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("{}");
    }) as unknown as typeof fetch;

    const results = await searchIconifyIcons("   ");
    expect(called).toBe(false);
    expect(results).toEqual([...DEFAULT_SUGGESTED_ICONS]);
  });

  test("queries curated dual-state prefixes, deduplicates filled siblings, and caches results", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      requestedUrls.push(String(input));
      return new Response(
        JSON.stringify({
          icons: [
            "ri:home-4-line",
            "ri:home-4-fill",
            "mingcute:home-2-line",
            "mingcute:home-2-fill",
            "ph:house",
            "ph:house-fill",
            "ri:heart-fill",
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const results = await searchIconifyIcons("home");
    expect(requestedUrls).toEqual([
      "https://api.iconify.design/search?query=home&prefixes=ri,mingcute,ph&limit=36",
    ]);
    expect(results).toEqual([
      "ri:home-4-line",
      "mingcute:home-2-line",
      "ph:house",
      "ri:heart-fill",
    ]);

    const cached = await searchIconifyIcons("HOME");
    expect(requestedUrls).toHaveLength(1);
    expect(cached).toEqual(results);
  });

  test("preserves filled variants when user explicitly searches fill/solid/bold", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          icons: ["ri:home-4-line", "ri:home-4-fill"],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const results = await searchIconifyIcons("home fill");
    expect(results).toEqual(["ri:home-4-line", "ri:home-4-fill"]);
  });

  test("supports direct prefix:name queries for arbitrary Iconify sets", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify({ icons: ["lucide:home", "lucide:house-plus"] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const results = await searchIconifyIcons("lucide:home");
    expect(requestedUrls).toEqual([
      "https://api.iconify.design/search?query=home&prefix=lucide&limit=36",
    ]);
    expect(results).toEqual(["lucide:home", "lucide:house-plus"]);

    expect(await searchIconifyIcons("tabler:")).toEqual([]);
  });
});

describe("fetchIconifyBatch", () => {
  test("groups all 18 default ri: icons into 1 single /ri.json batch request and caches them", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      const icons: Record<string, { body: string }> = {};
      for (const full of DEFAULT_SUGGESTED_ICONS) {
        const name = full.split(":")[1]!;
        icons[name] = { body: `<path fill="currentColor" d="${name}"/>` };
      }
      return new Response(JSON.stringify({ prefix: "ri", width: 24, height: 24, icons }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const first = await fetchIconifyBatch(DEFAULT_SUGGESTED_ICONS);
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toBe(
      `https://api.iconify.design/ri.json?icons=${DEFAULT_SUGGESTED_ICONS.map((n) => n.slice(3)).join(",")}`,
    );
    expect(first["ri:home-4-line"]).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="home-4-line"/></svg>',
    );

    const second = await fetchIconifyBatch(DEFAULT_SUGGESTED_ICONS);
    expect(requestedUrls).toHaveLength(1);
    expect(second).toEqual(first);
  });

  test("groups multi-prefix icons into 1 request per prefix", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/ri.json")) {
        return new Response(
          JSON.stringify({
            prefix: "ri",
            icons: {
              "home-4-line": { body: '<path d="M1"/>' },
              "archive-line": { body: '<path d="M2"/>' },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/mingcute.json")) {
        return new Response(
          JSON.stringify({
            prefix: "mingcute",
            icons: {
              "book-2-line": { body: '<path d="M3"/>' },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/ph.json")) {
        return new Response(
          JSON.stringify({
            prefix: "ph",
            width: 256,
            height: 256,
            icons: {
              house: { body: '<path d="M4"/>' },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const batch = await fetchIconifyBatch([
      "ri:home-4-line",
      "mingcute:book-2-line",
      "ph:house",
      "ri:archive-line",
    ]);

    expect(requestedUrls).toEqual([
      "https://api.iconify.design/ri.json?icons=home-4-line,archive-line",
      "https://api.iconify.design/mingcute.json?icons=book-2-line",
      "https://api.iconify.design/ph.json?icons=house",
    ]);
    expect(batch["ph:house"]).toContain('viewBox="0 0 256 256"');
    expect(batch["ri:archive-line"]).toContain('d="M2"');
  });

  test("resolves aliases including dimension overrides in Iconify JSON", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          prefix: "ri",
          width: 24,
          height: 24,
          icons: {
            "home-4-line": { body: '<path fill="currentColor" d="M1 1"/>' },
          },
          aliases: {
            "home-alias": { parent: "home-4-line", width: 28, height: 28, left: 1, top: 2 },
            "home-nested": { parent: "home-alias" },
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const batch = await fetchIconifyBatch(["ri:home-alias", "ri:home-nested"]);
    expect(batch["ri:home-alias"]).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="1 2 28 28"><path fill="currentColor" d="M1 1"/></svg>',
    );
    expect(batch["ri:home-nested"]).toBe(batch["ri:home-alias"]);
  });

  test("fails over from api.iconify.design HTTP 429 to api.simplesvg.com and remembers healthy host", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.startsWith("https://api.iconify.design")) {
        return new Response("Too Many Requests", { status: 429 });
      }
      if (url.startsWith("https://api.simplesvg.com")) {
        return new Response(
          JSON.stringify({
            prefix: "ri",
            icons: {
              "home-4-line": { body: '<path d="M1"/>' },
              "archive-line": { body: '<path d="M2"/>' },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("Unexpected host", { status: 500 });
    }) as unknown as typeof fetch;

    const first = await fetchIconifyBatch(["ri:home-4-line"]);
    expect(first["ri:home-4-line"]).toContain('d="M1"');
    expect(requestedUrls).toEqual([
      "https://api.iconify.design/ri.json?icons=home-4-line",
      "https://api.simplesvg.com/ri.json?icons=home-4-line",
    ]);

    const second = await fetchIconifyBatch(["ri:archive-line"]);
    expect(second["ri:archive-line"]).toContain('d="M2"');
    expect(requestedUrls).toEqual([
      "https://api.iconify.design/ri.json?icons=home-4-line",
      "https://api.simplesvg.com/ri.json?icons=home-4-line",
      "https://api.simplesvg.com/ri.json?icons=archive-line",
    ]);
  });

  test("does not permanently cache transient 429 failures across all hosts", async () => {
    let shouldFail = true;
    globalThis.fetch = (async () => {
      if (shouldFail) return new Response("Too Many Requests", { status: 429 });
      return new Response(
        JSON.stringify({ prefix: "ri", icons: { "home-4-line": { body: '<path d="M9"/>' } } }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const failed = await fetchIconifyBatch(["ri:home-4-line"]);
    expect(failed["ri:home-4-line"]).toBeNull();

    shouldFail = false;
    const recovered = await fetchIconifyBatch(["ri:home-4-line"]);
    expect(recovered["ri:home-4-line"]).toContain('d="M9"');
  });
});

describe("fetchIconifySvg & fetchIconifyIconPair", () => {
  const OUTLINE_SVG =
    '<?xml version="1.0"?><!-- icon --><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M1 1"/></svg>';
  const FILLED_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M2 2"/></svg>';

  test("fetches primary and derived active icon in 1 single batch JSON request", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      return new Response(
        JSON.stringify({
          prefix: "mingcute",
          width: 24,
          height: 24,
          icons: {
            "archive-line": { body: '<path fill="currentColor" d="M1 1"/>' },
            "archive-fill": { body: '<path fill="currentColor" d="M2 2"/>' },
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const pair = await fetchIconifyIconPair("mingcute:archive-line");
    expect(requestedUrls).toEqual([
      "https://api.iconify.design/mingcute.json?icons=archive-line,archive-fill",
    ]);
    expect(pair).toEqual({
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M1 1"/></svg>',
      activeIcon: FILLED_SVG,
    });
  });

  test("only fetches missing active variant when primary icon was already cached by picker batch", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/mingcute.json?icons=archive-line")) {
        return new Response(
          JSON.stringify({
            prefix: "mingcute",
            icons: { "archive-line": { body: '<path fill="currentColor" d="M1 1"/>' } },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/mingcute.json?icons=archive-fill")) {
        return new Response(
          JSON.stringify({
            prefix: "mingcute",
            icons: { "archive-fill": { body: '<path fill="currentColor" d="M2 2"/>' } },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    await fetchIconifyBatch(["mingcute:archive-line"]);
    const pair = await fetchIconifyIconPair("mingcute:archive-line");

    expect(requestedUrls).toEqual([
      "https://api.iconify.design/mingcute.json?icons=archive-line",
      "https://api.iconify.design/mingcute.json?icons=archive-fill",
    ]);
    expect(pair).toEqual({
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M1 1"/></svg>',
      activeIcon: FILLED_SVG,
    });
  });

  test("gracefully returns single icon when active variant is absent in JSON or set is outline-only", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/mingcute.json")) {
        return new Response(
          JSON.stringify({
            prefix: "mingcute",
            icons: { "archive-line": { body: '<path fill="currentColor" d="M2 2"/>' } },
            not_found: ["archive-fill"],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/lucide.json")) {
        return new Response(
          JSON.stringify({
            prefix: "lucide",
            icons: { home: { body: '<path fill="currentColor" d="M2 2"/>' } },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const fallback = await fetchIconifyIconPair("mingcute:archive-line");
    expect(requestedUrls).toEqual([
      "https://api.iconify.design/mingcute.json?icons=archive-line,archive-fill",
    ]);
    expect(fallback).toEqual({ icon: FILLED_SVG });

    requestedUrls.length = 0;
    const outlineOnly = await fetchIconifyIconPair("lucide:home");
    expect(requestedUrls).toEqual(["https://api.iconify.design/lucide.json?icons=home"]);
    expect(outlineOnly).toEqual({ icon: FILLED_SVG });
  });

  test("falls back to single .svg endpoint and strips XML header/comments if .json fails unexpectedly", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes(".json")) {
        return new Response("<html>Bad Gateway</html>", { status: 200 });
      }
      return new Response(OUTLINE_SVG, { status: 200 });
    }) as unknown as typeof fetch;

    const svg = await fetchIconifySvg("ri:home-4-line");
    expect(requestedUrls).toEqual([
      "https://api.iconify.design/ri.json?icons=home-4-line",
      "https://api.iconify.design/ri/home-4-line.svg?width=24&height=24",
    ]);
    expect(svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M1 1"/></svg>',
    );
  });
});

describe("buildSavedNavItem activeIcon handling", () => {
  test("preserves trimmed activeIcon when icon is present and strips it when icon is cleared", () => {
    const withPair = buildSavedNavItem({
      item: null,
      builtin: null,
      href: "/about",
      label: "About",
      localeLabels: {},
      icon: "  <svg><path/></svg>  ",
      activeIcon: "  <svg><rect/></svg>  ",
      iconOnly: true,
      tooltip: "About",
      external: false,
      visible: true,
    });
    expect(withPair.icon).toBe("<svg><path/></svg>");
    expect(withPair.activeIcon).toBe("<svg><rect/></svg>");
    expect(withPair.iconOnly).toBe(true);

    const withoutIcon = buildSavedNavItem({
      item: null,
      builtin: null,
      href: "/about",
      label: "About",
      localeLabels: {},
      icon: "   ",
      activeIcon: "<svg><rect/></svg>",
      iconOnly: true,
      tooltip: "",
      external: false,
      visible: true,
    });
    expect(withoutIcon.icon).toBeUndefined();
    expect(withoutIcon.activeIcon).toBeUndefined();
    expect(withoutIcon.iconOnly).toBeUndefined();
  });
});

describe("BoundedLruCache & readResponseTextLimited", () => {
  test("evicts least-recently-used entry when maxEntries is exceeded and expires past TTL", async () => {
    const cache = new BoundedLruCache<string>(2, 40);
    cache.set("a", "1");
    cache.set("b", "2");
    expect(cache.get("a")).toBe("1");
    cache.set("c", "3");
    expect(cache.has("b")).toBe(false);
    expect(cache.get("a")).toBe("1");
    expect(cache.get("c")).toBe("3");
    expect(cache.size).toBe(2);

    await new Promise((r) => setTimeout(r, 50));
    expect(cache.has("a")).toBe(false);
    expect(cache.get("c")).toBeUndefined();
  });

  test("cancels oversized response stream and returns null", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(100));
        controller.enqueue(new Uint8Array(100));
      },
      cancel() {
        cancelled = true;
      },
    });
    const out = await readResponseTextLimited(new Response(stream), 120);
    expect(out).toBeNull();
    expect(cancelled).toBe(true);
  });
});
