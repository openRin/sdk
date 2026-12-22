import type { ProseEnhancerLoaders } from "./enhancer.ts";
import { applyImageFragmentDimensions } from "./image-fragment-dimensions.ts";

export interface ProsePreviewOptions extends ProseEnhancerLoaders {
  /** Return true when a newer render superseded this run or the container unmounted. */
  isStale?: () => boolean;
  /** Bind click-to-zoom shared lightbox handlers on images inside the container (default: true). */
  enableLightbox?: boolean;
}

function bindPreviewLightbox(root: HTMLElement, options: ProsePreviewOptions): void {
  if (options.enableLightbox === false) return;
  if (document.documentElement?.hasAttribute?.("data-rin-custom-lightbox")) return;

  const loadLightbox = options.loadLightbox ?? (() => import("@openrin/ui/lightbox"));
  const loadLightboxCss =
    options.loadLightboxCss ??
    (options.loadLightbox ? undefined : () => import("./prose-lightbox-css.ts"));
  const imgs = root.querySelectorAll<HTMLImageElement>("img");
  for (const img of imgs) {
    if (img.dataset.rinLightbox === "1") continue;
    img.dataset.rinLightbox = "1";
    img.style.cursor = "zoom-in";
    img.addEventListener("click", (event) => {
      if (document.documentElement?.hasAttribute?.("data-rin-custom-lightbox")) return;
      event.preventDefault();
      const groupImgs = Array.from(root.querySelectorAll<HTMLImageElement>("img"));
      const items = (groupImgs.length > 0 ? groupImgs : [img]).map((node) => {
        const src = node.dataset.rinOriginalSrc || node.currentSrc || node.src;
        const displayedSrc = node.currentSrc || node.src || "";
        return {
          src,
          previewSrc: displayedSrc && displayedSrc !== src ? displayedSrc : undefined,
          alt: node.alt || undefined,
          caption: node.dataset.rinCaption || node.alt || undefined,
          sourceEl: node,
        };
      });
      const index = Math.max(groupImgs.indexOf(img), 0);
      const openEvent = new CustomEvent("rin:lightbox:open", {
        cancelable: true,
        detail: { items, index, trigger: img },
      });
      if (!document.dispatchEvent(openEvent)) return;
      if (loadLightboxCss) {
        void Promise.all([loadLightboxCss(), loadLightbox()]).then(([, mod]) =>
          mod.openLightbox(items, index),
        );
      } else {
        void loadLightbox().then((mod) => mod.openLightbox(items, index));
      }
    });
  }
}

/**
 * Enhances a single rendered Markdown container (e.g. Admin Editor preview or
 * Moments feed) with the same dynamic browser features as public pages.
 * All heavy vendor libraries stay behind lazy `import()` calls and are only
 * loaded when matching elements exist inside `root`.
 */
export async function enhanceProseContainer(
  root: HTMLElement,
  options: ProsePreviewOptions = {},
): Promise<void> {
  const isAborted = () => Boolean(options.isStale?.()) || root.isConnected === false;
  if (isAborted()) return;

  applyImageFragmentDimensions(root.querySelectorAll<HTMLImageElement>("img"));
  bindPreviewLightbox(root, options);

  const tasks: Promise<void>[] = [];

  const blurhashImgs = Array.from(
    root.querySelectorAll<HTMLImageElement>('img[data-rin-blurhash], img[src*="#blurhash="]'),
  ).filter(
    (img) =>
      img.dataset.rinBlurhashDisabled !== "1" &&
      img.dataset.rinBlurhashHydrated !== "1" &&
      img.dataset.rinBlurhash !== "1",
  );
  if (blurhashImgs.length > 0) {
    const loadBlurhash = options.loadBlurhash ?? (() => import("./prose-blurhash.ts"));
    tasks.push(
      loadBlurhash().then((m) => {
        if (!isAborted()) m.hydrateBlurHashImages(blurhashImgs);
      }),
    );
  }

  const mathEls = Array.from(
    root.querySelectorAll<HTMLElement>("[data-rin-math], .rin-math-inline, .rin-math-block"),
  ).filter(
    (el) =>
      el.dataset.rinMathRendered !== "1" &&
      !el.classList.contains("katex") &&
      !el.querySelector(".katex"),
  );
  const hasSsrKatex = Boolean(root.querySelector(".katex"));
  if (mathEls.length > 0) {
    const loadKatex = options.loadKatex ?? (() => import("./prose-katex.ts"));
    const loadKatexCss = options.loadKatexCss ?? (() => import("./prose-katex-css.ts"));
    tasks.push(
      Promise.all([loadKatexCss(), loadKatex()]).then(async ([, m]) => {
        if (!isAborted()) await m.enhanceMathElements(mathEls);
      }),
    );
  } else if (hasSsrKatex) {
    const loadKatexCss = options.loadKatexCss ?? (() => import("./prose-katex-css.ts"));
    tasks.push(loadKatexCss().then(() => undefined));
  }

  const mermaidPres = Array.from(
    root.querySelectorAll<HTMLElement>('pre[data-language="mermaid"]'),
  ).filter(
    (pre) => pre.dataset.rinMermaidRendered !== "1" && pre.dataset.rinMermaidPending !== "1",
  );
  if (mermaidPres.length > 0) {
    const loadMermaid = options.loadMermaid ?? (() => import("./prose-mermaid.ts"));
    for (const pre of mermaidPres) {
      pre.dataset.rinMermaidPending = "1";
    }
    tasks.push(
      loadMermaid()
        .then(async (m) => {
          if (isAborted()) {
            for (const pre of mermaidPres) delete pre.dataset.rinMermaidPending;
            return;
          }
          await m.renderMermaidBlocks(mermaidPres);
        })
        .catch((err) => {
          for (const pre of mermaidPres) delete pre.dataset.rinMermaidPending;
          throw err;
        }),
    );
  }

  const codePres = Array.from(root.querySelectorAll<HTMLElement>("pre[data-language]")).filter(
    (pre) => {
      if (pre.classList.contains("shiki")) return false;
      const lang = (pre.dataset.language || "").trim().toLowerCase();
      return Boolean(
        lang && lang !== "mermaid" && lang !== "text" && lang !== "plaintext" && lang !== "txt",
      );
    },
  );
  if (codePres.length > 0) {
    const loadShiki = options.loadShiki ?? (() => import("./prose-shiki.ts"));
    tasks.push(
      loadShiki().then(async (m) => {
        if (!isAborted()) await m.enhanceCodeBlocks(codePres);
      }),
    );
  }

  const liveEls = Array.from(root.querySelectorAll<HTMLElement>('[data-rin-live="1"]')).filter(
    (el) => el.dataset.rinLiveMounted !== "1",
  );
  if (liveEls.length > 0) {
    const loadLive = options.loadLive ?? (() => import("./prose-live.ts"));
    tasks.push(
      loadLive().then(async (m) => {
        if (!isAborted()) await m.enhanceLiveBlocks(liveEls);
      }),
    );
  }

  if (root.querySelector("table")) {
    const loadTableViewer = options.loadTableViewer ?? (() => import("@openrin/ui/table-viewer"));
    const loadTableViewerCss =
      options.loadTableViewerCss ??
      (options.loadTableViewer ? undefined : () => import("./prose-table-viewer-css.ts"));
    if (loadTableViewerCss) {
      tasks.push(
        Promise.all([loadTableViewerCss(), loadTableViewer()]).then(([, m]) => {
          if (!isAborted()) m.enhanceProseTables(root);
        }),
      );
    } else {
      tasks.push(
        loadTableViewer().then((m) => {
          if (!isAborted()) m.enhanceProseTables(root);
        }),
      );
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}
