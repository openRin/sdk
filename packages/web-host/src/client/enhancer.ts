import { copyToClipboard } from "@openrin/ui/clipboard";
import { bindProseUnlockListener } from "../lib/prose-unlock.ts";
import "./enhancer-core.ts";
import { applyImageFragmentDimensions } from "./image-fragment-dimensions.ts";
import { hydrateBlurHashImages } from "./prose-blurhash.ts";
import { observeFirstViewportHit, observeViewportBatch } from "./viewport-lazy.ts";

export interface ProseEnhancerLoaders {
  loadShiki?: () => Promise<{ enhanceCodeBlocks: (pres: readonly HTMLElement[]) => Promise<void> }>;
  loadKatex?: () => Promise<{
    enhanceMathElements: (els: readonly HTMLElement[]) => Promise<void>;
  }>;
  loadKatexCss?: () => Promise<unknown>;
  loadMermaid?: () => Promise<{
    renderMermaidBlocks: (pres: readonly HTMLElement[]) => Promise<void>;
  }>;
  loadLive?: () => Promise<{
    enhanceLiveBlocks: (els: readonly HTMLElement[]) => Promise<void>;
  }>;
  loadBlurhash?: () => Promise<{
    hydrateBlurHashImages: (images?: Iterable<HTMLImageElement>) => void;
  }>;
  loadLightboxCss?: () => Promise<unknown>;
  loadLightbox?: () => Promise<{
    collectLightboxGallery: (
      trigger: HTMLImageElement,
      selector?: string,
    ) => {
      items: Array<{
        src: string;
        previewSrc?: string;
        alt?: string;
        caption?: string;
        sourceEl?: HTMLImageElement | null;
      }>;
      index: number;
    };
    openLightbox: (
      items: ReadonlyArray<{
        src: string;
        previewSrc?: string;
        alt?: string;
        caption?: string;
        sourceEl?: HTMLImageElement | null;
      }>,
      initialIndex?: number,
    ) => unknown;
  }>;
  loadTableViewerCss?: () => Promise<unknown>;
  loadTableViewer?: () => Promise<{
    enhanceProseTables: (
      root: ParentNode,
      options?: { labels?: Partial<{ expand: string; close: string; title: string }> },
    ) => void;
  }>;
}

function addCopyButtons(marker: HTMLElement): void {
  const copyLabel = marker.dataset.copyLabel || "Copy";
  const copiedLabel = marker.dataset.copiedLabel || "Copied";

  for (const pre of document.querySelectorAll<HTMLElement>(".rin-prose pre")) {
    if (pre.dataset.rinEnhanced === "1") continue;
    if (pre.dataset.language?.trim().toLowerCase() === "mermaid") continue;
    pre.dataset.rinEnhanced = "1";
    const text = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = copyLabel;
    button.setAttribute("aria-label", copyLabel);
    button.className = "rin-copy-btn";
    button.addEventListener("click", async () => {
      await copyToClipboard(text, {
        onSuccess: () => {
          button.textContent = copiedLabel;
          button.dataset.copied = "true";
          setTimeout(() => {
            button.textContent = copyLabel;
            delete button.dataset.copied;
          }, 1500);
        },
      });
    });
    let wrap = pre.parentElement;
    if (!wrap?.classList.contains("rin-code-block")) {
      wrap = document.createElement("div");
      wrap.className = "rin-code-block";
      pre.parentNode?.insertBefore(wrap, pre);
      wrap.appendChild(pre);
    }
    wrap.appendChild(button);
  }
}

const LIGHTBOX_SELECTOR = ".rin-prose img, img[data-rin-lightbox-target]";

function addLightbox(loaders: ProseEnhancerLoaders): void {
  if (document.documentElement?.hasAttribute?.("data-rin-custom-lightbox")) return;
  const loadLightbox = loaders.loadLightbox ?? (() => import("@openrin/ui/lightbox"));
  const loadLightboxCss =
    loaders.loadLightboxCss ??
    (loaders.loadLightbox ? undefined : () => import("./prose-lightbox-css.ts"));
  for (const img of document.querySelectorAll<HTMLImageElement>(LIGHTBOX_SELECTOR)) {
    if (img.dataset.rinLightbox === "1") continue;
    img.dataset.rinLightbox = "1";
    img.style.cursor = "zoom-in";
    img.addEventListener("click", (event) => {
      if (document.documentElement?.hasAttribute?.("data-rin-custom-lightbox")) return;
      event.preventDefault();
      const container = img.closest?.("[data-rin-lightbox-group], .rin-prose") ?? null;
      const groupImgs = container
        ? Array.from(container.querySelectorAll<HTMLImageElement>(LIGHTBOX_SELECTOR))
        : [img];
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
      const found = groupImgs.indexOf(img);
      const index = Math.max(found, 0);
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

const BLURHASH_SELECTOR = 'img[data-rin-blurhash], img[src*="#blurhash="]';

export { bindProseUnlockListener };

export function enhanceProse(loaders: ProseEnhancerLoaders = {}): void {
  applyImageFragmentDimensions(document.querySelectorAll<HTMLImageElement>('img[src*="#"]'));

  const blurhashImgs = Array.from(
    document.querySelectorAll<HTMLImageElement>(BLURHASH_SELECTOR),
  ).filter(
    (img) =>
      img.dataset.rinBlurhashDisabled !== "1" &&
      img.dataset.rinBlurhashHydrated !== "1" &&
      img.dataset.rinBlurhash !== "1",
  );
  if (blurhashImgs.length > 0) {
    if (loaders.loadBlurhash) {
      void loaders.loadBlurhash().then((m) => m.hydrateBlurHashImages(blurhashImgs));
    } else {
      hydrateBlurHashImages(blurhashImgs);
    }
  }

  const marker = document.querySelector<HTMLElement>("[data-rin-prose-enhance]");
  if (!marker) return;

  const loadShiki = loaders.loadShiki ?? (() => import("./prose-shiki.ts"));
  const loadKatex = loaders.loadKatex ?? (() => import("./prose-katex.ts"));
  const loadKatexCss = loaders.loadKatexCss ?? (() => import("./prose-katex-css.ts"));
  const loadMermaid = loaders.loadMermaid ?? (() => import("./prose-mermaid.ts"));
  const loadLive = loaders.loadLive ?? (() => import("./prose-live.ts"));

  if ("hasCode" in marker.dataset) {
    addCopyButtons(marker);
    const codePres = Array.from(
      document.querySelectorAll<HTMLElement>(".rin-prose pre[data-language]"),
    ).filter((pre) => {
      if (pre.classList.contains("shiki")) return false;
      const lang = (pre.dataset.language || "").trim().toLowerCase();
      return Boolean(
        lang && lang !== "mermaid" && lang !== "text" && lang !== "plaintext" && lang !== "txt",
      );
    });
    if (codePres.length > 0) {
      observeViewportBatch(codePres, (batch) =>
        loadShiki().then((m) => m.enhanceCodeBlocks(batch)),
      );
    }
  }

  if ("hasMath" in marker.dataset) {
    const mathEls = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".rin-prose [data-rin-math], .rin-prose .rin-math-inline, .rin-prose .rin-math-block",
      ),
    ).filter(
      (el) =>
        el.dataset.rinMathRendered !== "1" &&
        !el.classList.contains("katex") &&
        !el.querySelector(".katex"),
    );

    if (mathEls.length > 0) {
      let katexCssRequested = false;
      observeViewportBatch(mathEls, (batch) => {
        if (!katexCssRequested) {
          katexCssRequested = true;
          void loadKatexCss();
        }
        return loadKatex().then((m) => m.enhanceMathElements(batch));
      });
    }

    const ssrMathEls = Array.from(document.querySelectorAll<HTMLElement>(".rin-prose .katex"));
    if (ssrMathEls.length > 0) {
      observeFirstViewportHit(ssrMathEls, () => loadKatexCss().then(() => undefined));
    }
  }

  if ("hasMermaid" in marker.dataset) {
    const mermaidPres = Array.from(
      document.querySelectorAll<HTMLElement>('.rin-prose pre[data-language="mermaid"]'),
    ).filter(
      (pre) => pre.dataset.rinMermaidRendered !== "1" && pre.dataset.rinMermaidPending !== "1",
    );
    if (mermaidPres.length > 0) {
      for (const pre of mermaidPres) {
        pre.dataset.rinMermaidPending = "1";
      }
      observeViewportBatch(mermaidPres, (batch) =>
        loadMermaid().then((m) => m.renderMermaidBlocks(batch)),
      );
    }
  }

  if ("hasLive" in marker.dataset || document.querySelector('.rin-prose [data-rin-live="1"]')) {
    const liveEls = Array.from(
      document.querySelectorAll<HTMLElement>('.rin-prose [data-rin-live="1"]'),
    ).filter((el) => el.dataset.rinLiveMounted !== "1");
    if (liveEls.length > 0) {
      observeViewportBatch(liveEls, (batch) => loadLive().then((m) => m.enhanceLiveBlocks(batch)));
    }
  }

  if ("hasImages" in marker.dataset) {
    addLightbox(loaders);
  }

  if ("hasTables" in marker.dataset || document.querySelector(".rin-prose table")) {
    const tableContainers = Array.from(document.querySelectorAll<HTMLElement>(".rin-prose")).filter(
      (el) => Boolean(el.querySelector("table")),
    );
    if (tableContainers.length > 0) {
      const loadTableViewer = loaders.loadTableViewer ?? (() => import("@openrin/ui/table-viewer"));
      const loadTableViewerCss =
        loaders.loadTableViewerCss ??
        (loaders.loadTableViewer ? undefined : () => import("./prose-table-viewer-css.ts"));
      const expandLabel = marker.dataset.expandTableLabel;
      const options = expandLabel ? { labels: { expand: expandLabel } } : undefined;
      const applyTables = (mod: {
        enhanceProseTables: (
          root: ParentNode,
          opts?: { labels?: Partial<{ expand: string; close: string; title: string }> },
        ) => void;
      }) => {
        for (const container of tableContainers) {
          mod.enhanceProseTables(container, options);
        }
      };
      if (loadTableViewerCss) {
        void Promise.all([loadTableViewerCss(), loadTableViewer()]).then(([, mod]) =>
          applyTables(mod),
        );
      } else {
        void loadTableViewer().then(applyTables);
      }
    }
  }
}

if (typeof document !== "undefined") {
  bindProseUnlockListener(document, () => {
    void enhanceProse();
  });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => enhanceProse());
  } else {
    enhanceProse();
  }
}
