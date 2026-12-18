import { copyToClipboard } from "@openrin/ui/clipboard";
import "./enhancer-core.ts";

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
      wrap.append(pre);
    }
    wrap.append(button);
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

      frame.append(zoom, closeBtn);
      dialog.append(frame);
      dialog.addEventListener("click", () => dialog.close());
      dialog.addEventListener("close", () => dialog.remove());
      document.body.append(dialog);
      dialog.showModal();
      requestAnimationFrame(() => {
        frame.dataset.open = "true";
      });
    });
  }
}

function enhanceProse(): void {
  const marker = document.querySelector<HTMLElement>("[data-rin-prose-enhance]");
  if (!marker) return;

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
      void import("./prose-shiki.ts").then((m) => m.enhanceCodeBlocks(codePres));
    }
  }

  if ("hasMath" in marker.dataset) {
    const mathEls = Array.from(
      document.querySelectorAll<HTMLElement>(".rin-prose [data-rin-math]"),
    );
    if (mathEls.length > 0) {
      void import("./prose-katex.ts").then((m) => m.enhanceMathElements(mathEls));
    } else if (document.querySelector(".rin-prose .katex")) {
      void import("./prose-katex-css.ts");
    }
  }

  if ("hasMermaid" in marker.dataset) {
    const mermaidPres = Array.from(
      document.querySelectorAll<HTMLElement>('.rin-prose pre[data-language="mermaid"]'),
    );
    if (mermaidPres.length > 0) {
      void import("./prose-mermaid.ts").then((m) => m.enhanceMermaidBlocks(mermaidPres));
    }
  }

  if ("hasImages" in marker.dataset) {
    addLightbox();
  }
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", enhanceProse);
  } else {
    enhanceProse();
  }
}
