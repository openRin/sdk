import { afterEach, describe, expect, test } from "bun:test";
import {
  EMPTY_FAVICON_HREF,
  FAVICON_STORAGE_KEY,
  isIosOrIpadOs,
  syncDocumentFavicon,
} from "../lib/favicon.ts";

interface MockLink {
  rel: string;
  attrs: Map<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  remove(): void;
}

function installDomEnv(navigatorInit: {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
}) {
  const g = globalThis as Record<string, unknown>;
  const prevDocument = g.document;
  const prevNavigator = g.navigator;
  const prevLocalStorage = g.localStorage;

  const links: MockLink[] = [];
  const store = new Map<string, string>();

  const makeLink = (rel: string): MockLink => {
    const attrs = new Map<string, string>([["rel", rel]]);
    const link: MockLink = {
      get rel() {
        return attrs.get("rel") ?? "";
      },
      set rel(val: string) {
        attrs.set("rel", val);
      },
      attrs,
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => {
        attrs.set(name, value);
      },
      removeAttribute: (name: string) => {
        attrs.delete(name);
      },
      remove: () => {
        const idx = links.indexOf(link);
        if (idx !== -1) links.splice(idx, 1);
      },
    };
    return link;
  };

  const matchSelector = (selector: string): MockLink | null => {
    const m = selector.match(/^link\[rel="([^"]+)"\]$/);
    if (!m) return null;
    return links.find((l) => l.rel === m[1]) ?? null;
  };

  g.document = {
    head: {
      appendChild(el: MockLink) {
        links.push(el);
        return el;
      },
    },
    createElement(tag: string) {
      if (tag !== "link") throw new Error(`unexpected tag ${tag}`);
      return makeLink("");
    },
    querySelector: matchSelector,
  };

  Object.defineProperty(g, "navigator", {
    configurable: true,
    value: navigatorInit,
  });

  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };

  return {
    links,
    store,
    restore() {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevNavigator !== undefined) {
        Object.defineProperty(g, "navigator", {
          configurable: true,
          value: prevNavigator,
        });
      }
      if (prevLocalStorage === undefined) delete g.localStorage;
      else g.localStorage = prevLocalStorage;
    },
  };
}

let cleanup: (() => void) | null = null;

afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe("favicon sync and apple-touch-icon gating", () => {
  test("isIosOrIpadOs detects iOS/iPadOS devices and rejects desktop/Android", () => {
    expect(
      isIosOrIpadOs({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        platform: "MacIntel",
        maxTouchPoints: 0,
      }),
    ).toBe(false);
    expect(
      isIosOrIpadOs({
        userAgent:
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        platform: "Linux x86_64",
        maxTouchPoints: 0,
      }),
    ).toBe(false);
    expect(
      isIosOrIpadOs({
        userAgent:
          "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36",
        platform: "Linux armv8l",
        maxTouchPoints: 5,
      }),
    ).toBe(false);
    expect(
      isIosOrIpadOs({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
        platform: "iPhone",
        maxTouchPoints: 5,
      }),
    ).toBe(true);
    expect(
      isIosOrIpadOs({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 5,
      }),
    ).toBe(true);
  });

  test("desktop browser sets rel=icon without injecting rel=apple-touch-icon", () => {
    const env = installDomEnv({
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
      platform: "Linux x86_64",
      maxTouchPoints: 0,
    });
    cleanup = env.restore;

    syncDocumentFavicon("/blob/uploads/avatar.webp");
    expect(env.store.get(FAVICON_STORAGE_KEY)).toBe("/blob/uploads/avatar.webp");
    const icon = env.links.find((l) => l.rel === "icon");
    expect(icon?.getAttribute("href")).toBe("/blob/uploads/avatar.webp");
    expect(icon?.getAttribute("type")).toBe("image/webp");
    expect(env.links.find((l) => l.rel === "apple-touch-icon")).toBeUndefined();
  });

  test("iOS/iPadOS injects rel=apple-touch-icon and clearing removes it", () => {
    const env = installDomEnv({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
      platform: "MacIntel",
      maxTouchPoints: 5,
    });
    cleanup = env.restore;

    syncDocumentFavicon("/blob/uploads/avatar.webp");
    expect(env.links.find((l) => l.rel === "icon")?.getAttribute("href")).toBe(
      "/blob/uploads/avatar.webp",
    );
    expect(env.links.find((l) => l.rel === "apple-touch-icon")?.getAttribute("href")).toBe(
      "/blob/uploads/avatar.webp",
    );

    syncDocumentFavicon("");
    expect(env.store.has(FAVICON_STORAGE_KEY)).toBe(false);
    expect(env.links.find((l) => l.rel === "icon")?.getAttribute("href")).toBe(EMPTY_FAVICON_HREF);
    expect(env.links.find((l) => l.rel === "icon")?.getAttribute("sizes")).toBeNull();
    expect(env.links.find((l) => l.rel === "apple-touch-icon")).toBeUndefined();
  });

  test("prefers md/sm variant for rel=icon and apple variant for apple-touch-icon on iOS, ignoring variants for SVG", () => {
    const variants = {
      sm: "/blob/fav-32.webp",
      md: "/blob/fav-64.webp",
      apple: "/blob/fav-180.webp",
    };

    const env = installDomEnv({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
      platform: "iPhone",
      maxTouchPoints: 5,
    });
    cleanup = env.restore;

    syncDocumentFavicon("/blob/fav-180.webp", false, variants);
    const icon = env.links.find((l) => l.rel === "icon");
    expect(icon?.getAttribute("href")).toBe("/blob/fav-64.webp");
    expect(icon?.getAttribute("sizes")).toBe("64x64");
    const apple = env.links.find((l) => l.rel === "apple-touch-icon");
    expect(apple?.getAttribute("href")).toBe("/blob/fav-180.webp");
    expect(apple?.getAttribute("sizes")).toBe("180x180");

    // Fallback to sm when md is omitted
    syncDocumentFavicon("/blob/fav-180.webp", false, { sm: "/blob/fav-32.webp" });
    expect(icon?.getAttribute("href")).toBe("/blob/fav-32.webp");
    expect(icon?.getAttribute("sizes")).toBe("32x32");
    expect(apple?.getAttribute("href")).toBe("/blob/fav-180.webp");

    // SVG keeps vector href and ignores stale raster variants
    syncDocumentFavicon("/blob/fav.svg", false, variants);
    expect(icon?.getAttribute("href")).toBe("/blob/fav.svg");
    expect(icon?.getAttribute("type")).toBe("image/svg+xml");
    expect(icon?.getAttribute("sizes")).toBeNull();
    expect(apple?.getAttribute("href")).toBe("/blob/fav.svg");
  });
});
