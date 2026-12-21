import { afterEach, describe, expect, test } from "bun:test";
import type { LanguageRegistration } from "shiki/core";
import { enhanceProse } from "../../client/enhancer.ts";
import {
  hydrateBlurHashImages,
  pruneDisconnectedBlurHashTargets,
} from "../../client/prose-blurhash.ts";
import {
  createMermaidConfig,
  enhanceMermaidBlocks,
  type MermaidInitConfig,
  type MermaidLike,
  resetMermaidStateForTests,
} from "../../client/prose-mermaid.ts";
import { enhanceCodeBlocks, type ShikiHighlighterLike } from "../../client/prose-shiki.ts";
import {
  createCodePre,
  flushMicrotasks,
  installMockDom,
  MockIntersectionObserver,
  MockMutationObserver,
} from "./prose-dom-fixture.ts";

let restoreDom: (() => void) | null = null;

afterEach(() => {
  resetMermaidStateForTests();
  restoreDom?.();
  restoreDom = null;
});

describe("Mermaid dagre layout & viewport-lazy rendering", () => {
  test('createMermaidConfig enforces layout: "dagre" and strict security', () => {
    const light = createMermaidConfig(false);
    const dark = createMermaidConfig(true);
    expect(light.layout).toBe("dagre");
    expect(light.startOnLoad).toBe(false);
    expect(light.securityLevel).toBe("strict");
    expect(dark.layout).toBe("dagre");
    expect(dark.theme).toBe("redux-dark-color");
  });

  test("defers mermaid load until first intersection, unobserves triggered targets, and theme-rerenders only already-rendered diagrams", async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const prose = env.createElement("div");
    prose.className = "rin-prose";
    const m1 = createCodePre("mermaid", "graph TD; A-->B;");
    const m2 = createCodePre("mermaid", "graph LR; C-->D;");
    prose.append(m1, m2);
    env.body.append(prose);

    let loadCount = 0;
    const initConfigs: MermaidInitConfig[] = [];
    const renderedSources: string[] = [];
    const mockMermaid: MermaidLike = {
      initialize(cfg) {
        initConfigs.push(cfg);
      },
      async render(_id, src) {
        renderedSources.push(src);
        return { svg: `<svg data-src="${src}"></svg>` };
      },
    };

    await enhanceMermaidBlocks([m1 as unknown as HTMLElement, m2 as unknown as HTMLElement], {
      loadMermaid: async () => {
        loadCount += 1;
        return mockMermaid;
      },
    });

    expect(MockIntersectionObserver.instances).toHaveLength(1);
    const io = MockIntersectionObserver.instances[0]!;
    expect(io.options?.rootMargin).toBe("300px 0px");
    expect(loadCount).toBe(0);
    expect(m1.dataset.rinMermaidPending).toBe("1");
    expect(m2.dataset.rinMermaidPending).toBe("1");

    // First diagram enters viewport -> loads mermaid once & renders only m1
    io.trigger([m1]);
    await flushMicrotasks(8);

    expect(loadCount).toBe(1);
    expect(io.unobserved).toContain(m1 as unknown as Element);
    expect(initConfigs[0]?.layout).toBe("dagre");
    expect(renderedSources).toEqual(["graph TD; A-->B;"]);
    expect(m1.dataset.rinMermaidRendered).toBe("1");
    expect(m2.dataset.rinMermaidPending).toBe("1");
    expect(m2.dataset.rinMermaidRendered).toBeUndefined();

    // Toggle dark mode: ONLY already-rendered m1 re-renders; pending m2 stays untouched
    env.root.classList.add("dark");
    MockMutationObserver.instances[0]?.notify();
    await flushMicrotasks(8);

    expect(initConfigs).toHaveLength(2);
    expect(initConfigs[1]?.theme).toBe("redux-dark-color");
    expect(initConfigs[1]?.layout).toBe("dagre");
    expect(renderedSources).toEqual(["graph TD; A-->B;", "graph TD; A-->B;"]);
    expect(m2.dataset.rinMermaidPending).toBe("1");

    // Second diagram later enters viewport -> renders in already-configured dark mode
    io.trigger([m2]);
    await flushMicrotasks(8);

    expect(io.disconnected).toBe(true);
    expect(renderedSources).toEqual(["graph TD; A-->B;", "graph TD; A-->B;", "graph LR; C-->D;"]);
    expect(m2.dataset.rinMermaidRendered).toBe("1");
  });

  test("falls back to immediate render when IntersectionObserver is unavailable", async () => {
    const env = installMockDom(false);
    restoreDom = env.restore;

    const prose = env.createElement("div");
    const m1 = createCodePre("mermaid", "graph TD; X-->Y;");
    prose.append(m1);
    env.body.append(prose);

    const rendered: string[] = [];
    await enhanceMermaidBlocks([m1 as unknown as HTMLElement], {
      loadMermaid: async () => ({
        initialize() {},
        async render(_id, src) {
          rendered.push(src);
          return { svg: "<svg></svg>" };
        },
      }),
    });

    expect(rendered).toEqual(["graph TD; X-->Y;"]);
    expect(m1.dataset.rinMermaidRendered).toBe("1");
  });
});

describe("Shiki parallel Promise.all loading", () => {
  test("kicks off loadShiki() and all distinct language loaders concurrently in the same tick", async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const prose = env.createElement("div");
    const tsPre = createCodePre("ts", "const x: number = 1;");
    const bashPre = createCodePre("bash", "echo hi");
    const brokenPre = createCodePre("broken", "???");
    prose.append(tsPre, bashPre, brokenPre);
    env.body.append(prose);

    const events: string[] = [];
    let resolveShiki!: (h: ShikiHighlighterLike) => void;
    const shikiDeferred = new Promise<ShikiHighlighterLike>((res) => {
      resolveShiki = res;
    });

    const loadedGrammars: string[] = [];
    const mockHighlighter: ShikiHighlighterLike = {
      async loadLanguage(reg) {
        loadedGrammars.push(reg[0]?.name ?? "unknown");
      },
      codeToHtml(code, opts) {
        return `<pre class="shiki" data-lang="${opts.lang}"><code>${code}</code></pre>`;
      },
    };

    const runPromise = enhanceCodeBlocks(
      [
        tsPre as unknown as HTMLElement,
        bashPre as unknown as HTMLElement,
        brokenPre as unknown as HTMLElement,
      ],
      {
        loadShiki: () => {
          events.push("start:shiki");
          return shikiDeferred;
        },
        langLoaders: {
          ts: async () => {
            events.push("start:ts");
            return { default: [{ name: "ts" } as LanguageRegistration] };
          },
          bash: async () => {
            events.push("start:bash");
            return { default: [{ name: "bash" } as LanguageRegistration] };
          },
          broken: async () => {
            events.push("start:broken");
            throw new Error("network error");
          },
        },
      },
    );

    // Before loadShiki() even resolves, all language imports MUST have already started!
    expect(events).toEqual(["start:shiki", "start:ts", "start:bash", "start:broken"]);

    resolveShiki(mockHighlighter);
    await runPromise;

    expect(loadedGrammars.sort()).toEqual(["bash", "ts"]);
    expect(prose.children[0]?.classList.contains("shiki")).toBe(true);
    expect(prose.children[1]?.classList.contains("shiki")).toBe(true);
    // Failed language leaves original <pre> intact without crashing the batch
    expect(prose.children[2]).toBe(brokenPre);
  });
});

describe("enhanceProse viewport-lazy gating (Shiki, KaTeX, Mermaid)", () => {
  test("gates Shiki, client KaTeX, SSR KaTeX CSS, and Mermaid behind 300px IntersectionObserver", async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const marker = env.createElement("div");
    marker.dataset.rinProseEnhance = "1";
    marker.dataset.hasCode = "1";
    marker.dataset.hasMath = "1";
    marker.dataset.hasMermaid = "1";

    const prose = env.createElement("div");
    prose.className = "rin-prose";

    const code1 = createCodePre("ts", "export const a = 1;");
    const code2 = createCodePre("go", "package main");
    const mathPlaceholder = env.createElement("span");
    mathPlaceholder.className = "rin-math-inline";
    mathPlaceholder.dataset.rinMath = "inline";
    mathPlaceholder.textContent = "E = mc^2";
    const ssrKatex = env.createElement("span");
    ssrKatex.className = "katex";
    const mmd = createCodePre("mermaid", "graph TD; A-->B;");

    prose.append(code1, code2, mathPlaceholder, ssrKatex, mmd);
    env.body.append(marker, prose);

    const shikiBatches: number[] = [];
    let katexLoads = 0;
    let katexCssLoads = 0;
    let mermaidLoads = 0;

    enhanceProse({
      loadShiki: async () => ({
        enhanceCodeBlocks: async (batch) => {
          shikiBatches.push(batch.length);
        },
      }),
      loadKatex: async () => {
        katexLoads += 1;
        return { enhanceMathElements: async () => {} };
      },
      loadKatexCss: async () => {
        katexCssLoads += 1;
      },
      loadMermaid: async () => {
        mermaidLoads += 1;
        return { renderMermaidBlocks: async () => {} };
      },
    });

    // Zero heavy imports triggered eagerly before viewport intersection
    expect(shikiBatches).toEqual([]);
    expect(katexLoads).toBe(0);
    expect(katexCssLoads).toBe(0);
    expect(mermaidLoads).toBe(0);
    expect(MockIntersectionObserver.instances).toHaveLength(4);
    for (const io of MockIntersectionObserver.instances) {
      expect(io.options?.rootMargin).toBe("300px 0px");
    }

    const [shikiIo, clientMathIo, ssrMathIo, mermaidIo] = MockIntersectionObserver.instances;

    // Both code blocks intersect in same callback -> batched into one call
    shikiIo!.trigger([code1, code2]);
    await flushMicrotasks();
    expect(shikiBatches).toEqual([2]);

    // Client math placeholder intersects -> imports both prose-katex & prose-katex-css
    clientMathIo!.trigger([mathPlaceholder]);
    await flushMicrotasks();
    expect(katexLoads).toBe(1);
    expect(katexCssLoads).toBe(1);

    // SSR .katex element intersects -> triggers CSS observer and disconnects
    ssrMathIo!.trigger([ssrKatex]);
    await flushMicrotasks();
    expect(katexCssLoads).toBe(2);
    expect(ssrMathIo!.disconnected).toBe(true);

    // Mermaid target intersects -> imports prose-mermaid
    mermaidIo!.trigger([mmd]);
    await flushMicrotasks();
    expect(mermaidLoads).toBe(1);
  });

  test('lazy-loads BlurHash decoder ONLY when img[src*="#blurhash="] exists and hydrates + cleans up cleanly', async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const plainImg = env.createElement("img");
    plainImg.setAttribute("src", "/blob/plain.webp");
    env.body.append(plainImg);

    let blurhashLoads = 0;
    enhanceProse({
      loadBlurhash: async () => {
        blurhashLoads += 1;
        return { hydrateBlurHashImages };
      },
    });
    await flushMicrotasks();
    // Zero BlurHash images -> 0 extra module loads
    expect(blurhashLoads).toBe(0);

    // Add a BlurHash image (even without [data-rin-prose-enhance] marker)
    const bhImg = env.createElement("img");
    bhImg.setAttribute(
      "src",
      "/blob/hero.webp#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj&width=1200&height=600",
    );
    env.body.append(bhImg);

    enhanceProse({
      loadBlurhash: async () => {
        blurhashLoads += 1;
        return { hydrateBlurHashImages };
      },
    });
    await flushMicrotasks();
    expect(blurhashLoads).toBe(1);

    // Image should be wrapped with a 32x16 canvas overlay and aspect-ratio set
    const wrapper = bhImg.parentElement!;
    expect(wrapper.className).toBe("rin-blurhash-wrap");
    expect(bhImg.style.aspectRatio).toBe("1200 / 600");
    const canvas = wrapper.children.find((c) => c.tagName === "canvas");
    expect(canvas).toBeDefined();
    expect(canvas!.width).toBe(32);
    expect(canvas!.height).toBe(16);
    expect(canvas!.lastPutImageData?.data.length).toBe(32 * 16 * 4);

    // Trigger error -> cleans up immediately and unwraps image back into body
    bhImg.dispatchEvent("error");
    expect(bhImg.parentElement).toBe(env.body);
    expect(env.body.children.some((c) => c.className === "rin-blurhash-wrap")).toBe(false);
    // Explicit fragment dimensions remain preserved on the img element after teardown
    expect(bhImg.getAttribute("width")).toBe("1200");
    expect(bhImg.getAttribute("height")).toBe("600");
    expect(bhImg.style.aspectRatio).toBe("");
  });

  test("backfills pre-rendered image hash dimensions, marks inline small icons, ignores invalid/XSS fragments, and preserves BlurHash dimensions on load (#635)", async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const prose = env.createElement("div");
    prose.className = "rin-prose";

    // Pre-rendered standalone SVG with #&width=48&height=48
    const soloP = env.createElement("p");
    const soloSvg = env.createElement("img");
    soloSvg.setAttribute("src", "https://img.example/icon.svg#&width=48&height=48");
    soloP.append(soloSvg);

    // Pre-rendered legacy double-escaped fragment (#&amp;width=48&amp;height=48)
    const legacyEscapedImg = env.createElement("img");
    legacyEscapedImg.setAttribute(
      "src",
      "https://img.example/legacy.svg#&amp;width=64&amp;height=64",
    );

    // Inline small image inside a paragraph alongside text
    const inlineP = env.createElement("p");
    inlineP.textContent = "Powered by ";
    const inlineIcon = env.createElement("img");
    inlineIcon.setAttribute("src", "https://img.example/badge.svg#&width=48&height=48");
    inlineP.append(inlineIcon);

    // Width-only image
    const widthOnly = env.createElement("img");
    widthOnly.setAttribute("src", "https://img.example/banner.png#width=200");

    // Invalid / XSS fragment values must be ignored
    const invalidImg = env.createElement("img");
    invalidImg.setAttribute(
      "src",
      'https://img.example/bad.png#width=0&height=99999&width=48"onerror=alert(1)',
    );

    // BlurHash image with explicit 150x150 dimensions
    const bhImg = env.createElement("img");
    bhImg.setAttribute(
      "src",
      "/blob/avatar.webp#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj&width=150&height=150",
    );

    // Already-complete BlurHash image still gets explicit dimensions applied
    const loadedBhImg = env.createElement("img");
    loadedBhImg.setAttribute(
      "src",
      "/blob/cached.webp#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj&width=120&height=80",
    );
    loadedBhImg.complete = true;
    loadedBhImg.naturalWidth = 120;

    prose.append(soloP, legacyEscapedImg, inlineP, widthOnly, invalidImg, bhImg, loadedBhImg);
    env.body.append(prose);

    enhanceProse({
      loadBlurhash: async () => ({ hydrateBlurHashImages }),
    });
    await flushMicrotasks();

    expect(soloSvg.getAttribute("width")).toBe("48");
    expect(soloSvg.getAttribute("height")).toBe("48");
    expect(soloSvg.dataset.rinInline).toBeUndefined();

    expect(legacyEscapedImg.getAttribute("width")).toBe("64");
    expect(legacyEscapedImg.getAttribute("height")).toBe("64");

    expect(inlineIcon.getAttribute("width")).toBe("48");
    expect(inlineIcon.getAttribute("height")).toBe("48");
    expect(inlineIcon.dataset.rinInline).toBe("1");

    expect(widthOnly.getAttribute("width")).toBe("200");
    expect(widthOnly.getAttribute("height")).toBeNull();

    expect(invalidImg.getAttribute("width")).toBeNull();
    expect(invalidImg.getAttribute("height")).toBeNull();

    expect(loadedBhImg.getAttribute("width")).toBe("120");
    expect(loadedBhImg.getAttribute("height")).toBe("80");

    // BlurHash image has explicit width/height attrs before and after load fade-out teardown
    expect(bhImg.getAttribute("width")).toBe("150");
    expect(bhImg.getAttribute("height")).toBe("150");
    expect(bhImg.style.aspectRatio).toBe("150 / 150");
    expect(bhImg.parentElement?.className).toBe("rin-blurhash-wrap");

    bhImg.naturalWidth = 600;
    bhImg.dispatchEvent("load");
    await new Promise((resolve) => setTimeout(resolve, 320));

    expect(bhImg.parentElement).toBe(prose);
    expect(bhImg.getAttribute("width")).toBe("150");
    expect(bhImg.getAttribute("height")).toBe("150");
    expect(bhImg.style.aspectRatio).toBe("");
    expect(bhImg.style.width).toBeUndefined();
  });

  test("hydrates cover-mode data-rin-blurhash without inline wrapper and skips when disabled", async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const card = env.createElement("div");
    card.className = "cover-card";
    const coverImg = env.createElement("img");
    coverImg.setAttribute("src", "/blob/cover.webp");
    coverImg.setAttribute("width", "1200");
    coverImg.setAttribute("height", "630");
    coverImg.dataset.rinBlurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
    coverImg.dataset.rinBlurhashMode = "cover";
    card.append(coverImg);

    const disabledImg = env.createElement("img");
    disabledImg.setAttribute(
      "src",
      "/blob/disabled.webp#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj&width=400&height=300",
    );
    disabledImg.dataset.rinBlurhashDisabled = "1";
    env.body.append(card, disabledImg);

    hydrateBlurHashImages([
      coverImg as unknown as HTMLImageElement,
      disabledImg as unknown as HTMLImageElement,
    ]);

    // Cover mode keeps img directly inside card (no inline-block wrapper) and sets position: relative
    expect(coverImg.parentElement).toBe(card);
    expect(card.style.position).toBe("relative");
    const canvas = card.children.find((c) => c.tagName === "canvas");
    expect(canvas).toBeDefined();
    expect(canvas!.style.objectFit).toBe("cover");
    expect(canvas!.style.position).toBe("absolute");
    expect(canvas!.style.transition).toBe("opacity 260ms ease");
    // Original BlurHash attribute is preserved and hydrated flag is separate
    expect(coverImg.dataset.rinBlurhash).toBe("LEHV6nWB2yk8pyo0adR*.7kCMdnj");
    expect(coverImg.dataset.rinBlurhashHydrated).toBe("1");

    // Disabled image is skipped completely
    expect(disabledImg.parentElement).toBe(env.body);
    expect(disabledImg.dataset.rinBlurhashHydrated).toBeUndefined();

    // Error removes cover overlay immediately
    coverImg.dispatchEvent("error");
    expect(card.children.find((c) => c.tagName === "canvas")).toBeUndefined();
    expect(
      card.children.find((c) => c.className.includes("rin-blurhash-progress")),
    ).toBeUndefined();
  });

  test("hides img during load, awaits img.decode() before reveal, mounts progress bar, and coordinates retryable fallback errors", async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const prose = env.createElement("div");
    prose.className = "rin-prose";
    const bhImg = env.createElement("img");
    bhImg.setAttribute("src", "/blob/_variants/photo/md.webp");
    bhImg.setAttribute("width", "800");
    bhImg.setAttribute("height", "600");
    bhImg.dataset.rinOriginalSrc = "/blob/photo.webp";
    bhImg.dataset.rinBlurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
    bhImg.style.opacity = "0.95";

    let resolveDecode!: () => void;
    bhImg.decode = () =>
      new Promise<void>((res) => {
        resolveDecode = res;
      });

    // Cached image should be marked loaded immediately with no wrapper
    const cachedImg = env.createElement("img");
    cachedImg.setAttribute("src", "/blob/cached.webp");
    cachedImg.dataset.rinBlurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
    cachedImg.complete = true;
    cachedImg.naturalWidth = 400;

    prose.append(bhImg, cachedImg);
    env.body.append(prose);

    // Omitting loadBlurhash hydrates synchronously inside enhanceProse()
    enhanceProse();

    expect(cachedImg.dataset.rinBlurhashHydrated).toBe("1");
    expect(cachedImg.dataset.rinBlurhashLoaded).toBe("1");
    expect(cachedImg.parentElement).toBe(prose);

    expect(bhImg.style.opacity).toBe("0");
    expect(bhImg.dataset.rinBlurhashLoaded).toBeUndefined();
    const wrapper = bhImg.parentElement!;
    expect(wrapper.className).toBe("rin-blurhash-wrap");
    expect(wrapper.style.display).toBeUndefined();
    const canvas = wrapper.children.find((c) => c.tagName === "canvas")!;
    expect(canvas.style.zIndex).toBe("2");
    const progress = wrapper.children.find((c) => c.className.includes("rin-blurhash-progress"))!;
    expect(progress).toBeDefined();
    expect(progress.classList.contains("is-loading")).toBe(true);

    // First error while fallback hasn't fired yet must keep BlurHash placeholder active
    bhImg.dispatchEvent("error");
    expect(bhImg.parentElement).toBe(wrapper);
    expect(bhImg.style.opacity).toBe("0");
    expect(bhImg.dataset.rinBlurhashLoaded).toBeUndefined();

    // Load fires -> still hidden until img.decode() resolves
    bhImg.naturalWidth = 800;
    bhImg.dispatchEvent("load");
    await flushMicrotasks(4);
    expect(bhImg.style.opacity).toBe("0");
    expect(bhImg.dataset.rinBlurhashLoaded).toBeUndefined();
    expect(canvas.style.opacity).toBe("1");

    // Once decode() resolves -> reveals image atomically and fades overlay + progress bar
    resolveDecode();
    await flushMicrotasks(4);
    expect(bhImg.dataset.rinBlurhashLoaded).toBe("1");
    expect(bhImg.style.opacity).toBe("0.95");
    expect(canvas.style.opacity).toBe("0");
    expect(progress.style.opacity).toBe("0");
    expect(progress.classList.contains("is-complete")).toBe(true);
    expect(progress.classList.contains("is-fading")).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(bhImg.parentElement).toBe(prose);
    expect(prose.children.some((c) => c.className.includes("rin-blurhash-wrap"))).toBe(false);
  });

  test("activates progress bar via IntersectionObserver for loading=lazy images and unobserves on final error", async () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const card = env.createElement("div");
    const lazyImg = env.createElement("img");
    lazyImg.setAttribute("src", "/blob/lazy.webp");
    lazyImg.setAttribute("loading", "lazy");
    lazyImg.loading = "lazy";
    lazyImg.dataset.rinOriginalSrc = "/blob/lazy-orig.webp";
    lazyImg.dataset.rinBlurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
    lazyImg.dataset.rinBlurhashMode = "cover";
    card.append(lazyImg);
    env.body.append(card);

    hydrateBlurHashImages([lazyImg as unknown as HTMLImageElement]);
    const progress = card.children.find((c) => c.className.includes("rin-blurhash-progress"))!;
    expect(progress.classList.contains("is-loading")).toBe(false);

    const io = MockIntersectionObserver.instances[0]!;
    expect(io.observed.has(lazyImg as unknown as Element)).toBe(true);

    io.trigger([lazyImg], true);
    expect(progress.classList.contains("is-loading")).toBe(true);
    expect(io.disconnected).toBe(true);

    // Final error after fallback tears down immediately and restores opacity
    lazyImg.dataset.rinFellBack = "1";
    lazyImg.dispatchEvent("error");
    expect(lazyImg.dataset.rinBlurhashLoaded).toBe("1");
    expect(lazyImg.style.opacity).toBe("");
    expect(card.children.find((c) => c.tagName === "canvas")).toBeUndefined();
    expect(
      card.children.find((c) => c.className.includes("rin-blurhash-progress")),
    ).toBeUndefined();
  });

  test("unobserves and cleans up unmounted lazy BlurHash images without leaking the observer", () => {
    const env = installMockDom(true);
    restoreDom = env.restore;

    const makeLazyImg = (name: string) => {
      const card = env.createElement("div");
      const img = env.createElement("img") as typeof card & { isConnected?: boolean };
      img.setAttribute("src", `/blob/${name}.webp`);
      img.setAttribute("loading", "lazy");
      img.loading = "lazy";
      img.dataset.rinBlurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
      img.dataset.rinBlurhashMode = "cover";
      img.isConnected = true;
      card.append(img);
      env.body.append(card);
      return { card, img };
    };

    const first = makeLazyImg("first");
    const second = makeLazyImg("second");

    hydrateBlurHashImages([
      first.img as unknown as HTMLImageElement,
      second.img as unknown as HTMLImageElement,
    ]);

    const io = MockIntersectionObserver.instances[0]!;
    expect(io.observed.size).toBe(2);

    // Unmount first image before it ever intersects -> non-intersecting observer callback cleans it up
    first.img.isConnected = false;
    io.trigger([first.img], false);

    expect(io.unobserved).toContain(first.img as unknown as Element);
    expect(io.observed.has(first.img as unknown as Element)).toBe(false);
    expect(first.card.children.find((c) => c.tagName === "canvas")).toBeUndefined();
    expect(io.disconnected).toBe(false);

    // Unmount second image -> next prune/hydration unobserves it and disconnects the observer
    second.img.isConnected = false;
    expect(pruneDisconnectedBlurHashTargets()).toBe(1);
    expect(io.unobserved).toContain(second.img as unknown as Element);
    expect(second.card.children.find((c) => c.tagName === "canvas")).toBeUndefined();
    expect(io.disconnected).toBe(true);
  });
});
