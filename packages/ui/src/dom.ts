import { CheckCircle2, Info, X, XCircle } from "lucide";
import { type DomChild, el, lucideSvg } from "./dom/dom-helpers.ts";

export {
  appendBlurHashFragment,
  type BlurHashMeta,
  decodeBlurHash,
  encodeBlurHash,
  encodeImageFileBlurHash,
  isValidBlurHash,
  parseBlurHashFragment,
} from "./dom/blurhash.ts";
export {
  collectLightboxGallery,
  type LightboxHandle,
  type LightboxItem,
  type LightboxLabels,
  type LightboxOptions,
  openLightbox,
} from "./dom/lightbox.ts";
export {
  enhanceProseTables,
  openTableViewer,
  resolveTableViewerLabels,
  type TableViewerHandle,
  type TableViewerLabels,
  type TableViewerOptions,
} from "./dom/table-viewer.ts";
export {
  createTurnstileWidget,
  type TurnstileWidgetHandle,
  type TurnstileWidgetOptions,
  type TurnstileWidgetState,
} from "./dom/turnstile.ts";
export { type DomChild, el, lucideSvg };

export type ToastTone = "default" | "success" | "error" | "info";

let toasterEl: HTMLElement | null = null;

function ensureToaster(): HTMLElement {
  if (!toasterEl || !document.body.contains(toasterEl)) {
    toasterEl = el("div", {
      class: "rin-toaster",
      role: "status",
      "aria-live": "polite",
    });
    document.body.append(toasterEl);
  }
  return toasterEl;
}

export function showToast(message: string, tone: ToastTone = "default"): void {
  const host = ensureToaster();
  const iconNode =
    tone === "success" ? CheckCircle2 : tone === "error" ? XCircle : tone === "info" ? Info : null;

  const closeBtn = el(
    "button",
    {
      type: "button",
      class: "rin-toast-close",
      "aria-label": "Dismiss",
      onClick: () => item.remove(),
    },
    lucideSvg(X, 14),
  );

  const item = el(
    "div",
    { class: "rin-toast", dataset: { tone } },
    iconNode ? el("span", { class: "rin-toast-icon" }, lucideSvg(iconNode, 16)) : null,
    el("span", { class: "rin-toast-message" }, message),
    closeBtn,
  );

  host.append(item);
  setTimeout(() => item.remove(), 4000);
}

export interface DialogHandle {
  open: () => void;
  close: () => void;
  setTitle: (title: string) => void;
}

const openDialogClosers: Array<() => void> = [];

export function createDialog(options: {
  title: string;
  size?: "sm" | "md" | "lg";
  topLayer?: boolean;
  body: HTMLElement;
  onClose?: () => void;
}): DialogHandle {
  const titleEl = el("h2", { class: "rin-dialog-title" }, options.title);
  let overlay: HTMLElement | null = null;
  let content: HTMLElement | null = null;

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && openDialogClosers[openDialogClosers.length - 1] === close) {
      event.stopPropagation();
      close();
    }
  }

  function close() {
    if (!overlay && !content) return;
    const idx = openDialogClosers.lastIndexOf(close);
    if (idx !== -1) openDialogClosers.splice(idx, 1);
    overlay?.remove();
    content?.remove();
    overlay = null;
    content = null;
    window.removeEventListener("keydown", onKeydown);
    options.onClose?.();
  }

  function open() {
    if (content) return;
    const topLayer = options.topLayer ? "true" : undefined;
    overlay = el("div", {
      class: "rin-dialog-overlay",
      dataset: { topLayer },
      onClick: close,
    });
    const closeBtn = el(
      "button",
      { type: "button", class: "rin-dialog-close", "aria-label": "Close", onClick: close },
      lucideSvg(X, 16),
    );
    content = el(
      "div",
      {
        class: "rin-dialog-content",
        role: "dialog",
        "aria-modal": "true",
        dataset: { size: options.size ?? "md", topLayer },
      },
      el(
        "div",
        { class: "rin-dialog-header" },
        el("div", { class: "rin-dialog-heading" }, titleEl),
        closeBtn,
      ),
      el("div", { class: "rin-dialog-body" }, options.body),
    );
    openDialogClosers.push(close);
    document.body.append(overlay, content);
    window.addEventListener("keydown", onKeydown);
  }

  return {
    open,
    close,
    setTitle: (title: string) => {
      titleEl.textContent = title;
    },
  };
}
