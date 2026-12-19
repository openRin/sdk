import { copyToClipboard } from "@openrin/ui/clipboard";
import "./enhancer-core.ts";
import { applyImageFragmentDimensions } from "./image-fragment-dimensions.ts";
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
  loadBlurhash?: () => Promise<{
    hydrateBlurHashImages: (images?: Iterable<HTMLImageElement>) => void;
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

function addLightbox(): void {
  for (const img of document.querySelectorAll<HTMLImageElement>(
    ".rin-prose img, img[data-rin-lightbox-target]",
  )) {
    if (img.dataset.rinLightbox === "1") continue;
    img.dataset.rinLightbox = "1";
    img.style.cursor = "zoom-in";
    img.addEventListener("click", (event) => {
      event.preventDefault();
      const dialog = document.createElement("dialog");
      dialog.className = "rin-lightbox-dialog";

      const frame = document.createElement("div");
      frame.className = "rin-lightbox-frame";

      const zoom = new Image();
      zoom.src = img.dataset.rinOriginalSrc || img.currentSrc || img.src;
      zoom.alt = img.alt;
      zoom.className = "rin-lightbox-img";

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", "Close");
      closeBtn.className = "rin-lightbox-close";
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        dialog.close();
      });

      frame.appendChild(zoom);
      frame.appendChild(closeBtn);
      dialog.appendChild(frame);
      dialog.addEventListener("click", () => dialog.close());
      dialog.addEventListener("close", () => dialog.remove());
      document.body.appendChild(dialog);
      dialog.showModal();
      requestAnimationFrame(() => {
        frame.dataset.open = "true";
      });
    });
  }
}

export function enhanceProse(loaders: ProseEnhancerLoaders = {}): void {
  applyImageFragmentDimensions(document.querySelectorAll<HTMLImageElement>('img[src*="#"]'));

  const blurhashImgs = document.querySelectorAll<HTMLImageElement>('img[src*="#blurhash="]');
  if (blurhashImgs.length > 0) {
    const loadBlurhash = loaders.loadBlurhash ?? (() => import("./prose-blurhash.ts"));
    void loadBlurhash().then((m) => m.hydrateBlurHashImages(blurhashImgs));
  }

  const marker = document.querySelector<HTMLElement>("[data-rin-prose-enhance]");
  if (!marker) return;

  const loadShiki = loaders.loadShiki ?? (() => import("./prose-shiki.ts"));
  const loadKatex = loaders.loadKatex ?? (() => import("./prose-katex.ts"));
  const loadKatexCss = loaders.loadKatexCss ?? (() => import("./prose-katex-css.ts"));
  const loadMermaid = loaders.loadMermaid ?? (() => import("./prose-mermaid.ts"));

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

  if ("hasImages" in marker.dataset) {
    addLightbox();
  }
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => enhanceProse());
  } else {
    enhanceProse();
  }
}
