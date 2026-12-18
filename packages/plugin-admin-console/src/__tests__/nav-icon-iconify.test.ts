import { afterEach, describe, expect, test } from "bun:test";
import { buildSavedNavItem } from "../admin/nav-helpers.ts";
import {
  DEFAULT_SUGGESTED_ICONS,
  deriveActiveVariantName,
  fetchIconifyIconPair,
  fetchIconifySvg,
  getIconifyPreviewUrl,
  searchIconifyIcons,
} from "../admin/nav-icon-iconify.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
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

describe("getIconifyPreviewUrl", () => {
  test("includes contrast-safe default color for light & dark mode", () => {
    expect(getIconifyPreviewUrl("ri:home-4-line")).toBe(
      "https://api.iconify.design/ri/home-4-line.svg?width=20&height=20&color=%2371717a",
    );
    expect(getIconifyPreviewUrl("bad")).toBe("");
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

  test("queries curated dual-state prefixes and deduplicates filled siblings", async () => {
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

describe("fetchIconifySvg & fetchIconifyIconPair", () => {
  const OUTLINE_SVG =
    '<?xml version="1.0"?><!-- icon --><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M1 1"/></svg>';
  const FILLED_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M2 2"/></svg>';

  test("strips XML header/comments and returns clean inline SVG", async () => {
    globalThis.fetch = (async () =>
      new Response(OUTLINE_SVG, { status: 200 })) as unknown as typeof fetch;

    const svg = await fetchIconifySvg("ri:home-4-line");
    expect(svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M1 1"/></svg>',
    );
  });

  test("fetches primary and derived active icon in parallel when available", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/ri/home-4-line.svg?width=24&height=24")) {
        return new Response(OUTLINE_SVG, { status: 200 });
      }
      if (url.endsWith("/ri/home-4-fill.svg?width=24&height=24")) {
        return new Response(FILLED_SVG, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const pair = await fetchIconifyIconPair("ri:home-4-line");
    expect(requestedUrls).toEqual([
      "https://api.iconify.design/ri/home-4-line.svg?width=24&height=24",
      "https://api.iconify.design/ri/home-4-fill.svg?width=24&height=24",
    ]);
    expect(pair).toEqual({
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M1 1"/></svg>',
      activeIcon: FILLED_SVG,
    });
  });

  test("gracefully falls back to single icon when active variant returns 404 or set is outline-only", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("home-4-line") || url.includes("lucide/home")) {
        return new Response(FILLED_SVG, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const fallback = await fetchIconifyIconPair("ri:home-4-line");
    expect(fallback).toEqual({ icon: FILLED_SVG });

    requestedUrls.length = 0;
    const outlineOnly = await fetchIconifyIconPair("lucide:home");
    expect(requestedUrls).toEqual([
      "https://api.iconify.design/lucide/home.svg?width=24&height=24",
    ]);
    expect(outlineOnly).toEqual({ icon: FILLED_SVG });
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
