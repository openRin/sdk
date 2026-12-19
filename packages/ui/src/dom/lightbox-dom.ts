import {
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Maximize,
  Minimize,
  RotateCcw,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide";
import { el, lucideSvg } from "./dom-helpers.ts";
import { computeSvgDisplaySize, isSvgImageUrl, type LightboxLabels } from "./lightbox-transform.ts";

export interface LightboxItem {
  src: string;
  previewSrc?: string;
  alt?: string;
  caption?: string;
  aspectRatio?: number;
  isSvg?: boolean;
}

const DEFAULT_SELECTOR = ".rin-prose img, img[data-rin-lightbox-target]";
const GALLERY_CONTAINER_SELECTOR =
  "[data-rin-lightbox-group], .classic-moment-item, .shiue-moment-item, .rin-prose";

export function collectLightboxGallery(
  trigger: HTMLImageElement,
  selector = DEFAULT_SELECTOR,
): { items: LightboxItem[]; index: number } {
  const container = trigger.closest?.(GALLERY_CONTAINER_SELECTOR) ?? null;
  const candidates = container
    ? Array.from(container.querySelectorAll<HTMLImageElement>(selector))
    : [trigger];
  const list = candidates.length > 0 ? candidates : [trigger];
  const items: LightboxItem[] = list.map((img) => {
    const displayedSrc = img.currentSrc || img.src;
    const src = img.dataset.rinOriginalSrc || displayedSrc;
    const previewSrc = displayedSrc && displayedSrc !== src ? displayedSrc : undefined;
    const rect = img.getBoundingClientRect?.();
    const aspectRatio =
      rect && rect.width > 0 && rect.height > 0
        ? rect.width / rect.height
        : img.naturalWidth > 0 && img.naturalHeight > 0
          ? img.naturalWidth / img.naturalHeight
          : undefined;
    const isSvg =
      isSvgImageUrl(src) ||
      (previewSrc ? isSvgImageUrl(previewSrc) : false) ||
      img.dataset.rinMediaType === "image/svg+xml" ||
      undefined;
    return {
      src,
      previewSrc,
      alt: img.alt || undefined,
      caption: img.dataset.rinCaption || img.alt || undefined,
      aspectRatio,
      isSvg,
    };
  });
  const found = list.indexOf(trigger);
  return { items, index: Math.max(found, 0) };
}

export function applyLightboxSvgSizing(
  img: HTMLImageElement,
  stage: HTMLElement,
  item: LightboxItem,
  force = false,
): void {
  const isSvg = force || Boolean(item.isSvg || isSvgImageUrl(item.src));
  if (!isSvg) {
    delete img.dataset.svg;
    img.style.width = "";
    img.style.height = "";
    return;
  }
  const ar =
    img.naturalWidth > 0 && img.naturalHeight > 0
      ? img.naturalWidth / img.naturalHeight
      : (item.aspectRatio ?? 1);
  const stageW = stage.clientWidth || (window.innerWidth || 1024) * 0.8;
  const stageH = stage.clientHeight || (window.innerHeight || 768) * 0.75;
  const { width, height } = computeSvgDisplaySize(stageW, stageH, ar);
  img.dataset.svg = "true";
  img.style.width = `${width}px`;
  img.style.height = `${height}px`;
}

export interface LightboxElements {
  dialog: HTMLDialogElement;
  stage: HTMLDivElement;
  img: HTMLImageElement;
  counterEl: HTMLSpanElement;
  captionEl: HTMLSpanElement;
  errorAltEl: HTMLSpanElement;
  zoomPctBtn: HTMLButtonElement;
  actualBtn: HTMLButtonElement;
  fullscreenBtn: HTMLButtonElement;
  fullscreenIconSlot: HTMLSpanElement;
  canFullscreen: boolean;
  setFullscreenUi: (active: boolean) => void;
}

export interface LightboxControlHandlers {
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  onToggleActual: () => void;
  onRotateLeft: () => void;
  onRotateRight: () => void;
  onToggleFullscreen: () => void;
}

function makeToolButton(label: string, content: Node | string, onClick: () => void) {
  return el(
    "button",
    {
      type: "button",
      class: "rin-lightbox-btn",
      "aria-label": label,
      title: label,
      onClick: (ev: Event) => {
        ev.stopPropagation();
        onClick();
      },
    },
    content,
  );
}

export function buildLightboxDom(
  labels: LightboxLabels,
  hasMultiple: boolean,
  handlers: LightboxControlHandlers,
): LightboxElements {
  const dialog = el("dialog", { class: "rin-lightbox-dialog", "aria-modal": "true" });
  const counterEl = el("span", { class: "rin-lightbox-counter" });
  const captionEl = el("span", { class: "rin-lightbox-caption" });
  const closeBtn = el(
    "button",
    {
      type: "button",
      class: "rin-lightbox-close",
      "aria-label": labels.close,
      title: labels.close,
      onClick: (ev: Event) => {
        ev.stopPropagation();
        handlers.onClose();
      },
    },
    lucideSvg(X, 20),
  );
  const topbar = el(
    "div",
    { class: "rin-lightbox-topbar" },
    el("div", { class: "rin-lightbox-meta" }, counterEl, captionEl),
    closeBtn,
  );

  const img = new Image();
  img.className = "rin-lightbox-img";
  img.draggable = false;
  const spinner = el("div", {
    class: "rin-lightbox-spinner",
    role: "status",
    "aria-label": labels.loading,
  });
  const errorAltEl = el("span", { class: "rin-lightbox-error-alt" });
  const errorBox = el(
    "div",
    { class: "rin-lightbox-error", role: "alert" },
    lucideSvg(ImageOff, 28),
    el("span", null, labels.loadError),
    errorAltEl,
  );
  const stage = el(
    "div",
    { class: "rin-lightbox-stage", dataset: { state: "loading" } },
    img,
    spinner,
    errorBox,
  );

  const zoomPctBtn = makeToolButton(labels.resetZoom, "100%", handlers.onReset);
  zoomPctBtn.classList.add("rin-lightbox-zoom-readout");
  const actualBtn = makeToolButton(labels.actualSize, "1:1", handlers.onToggleActual);
  actualBtn.classList.add("rin-lightbox-actual-btn");
  const fullscreenIconSlot = el(
    "span",
    { class: "rin-lightbox-icon-slot" },
    lucideSvg(Maximize, 16),
  );
  const fullscreenBtn = makeToolButton(
    labels.fullscreen,
    fullscreenIconSlot,
    handlers.onToggleFullscreen,
  );
  const docEl = document.documentElement as
    | (HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void })
    | null;
  const canFullscreen =
    document.fullscreenEnabled !== false &&
    Boolean(
      typeof docEl?.requestFullscreen === "function" ||
        typeof docEl?.webkitRequestFullscreen === "function",
    );
  if (!canFullscreen) fullscreenBtn.hidden = true;

  const toolbar = el(
    "div",
    { class: "rin-lightbox-toolbar", onClick: (ev: Event) => ev.stopPropagation() },
    makeToolButton(labels.zoomOut, lucideSvg(ZoomOut, 16), handlers.onZoomOut),
    zoomPctBtn,
    makeToolButton(labels.zoomIn, lucideSvg(ZoomIn, 16), handlers.onZoomIn),
    actualBtn,
    el("span", { class: "rin-lightbox-divider", "aria-hidden": "true" }),
    makeToolButton(labels.rotateLeft, lucideSvg(RotateCcw, 16), handlers.onRotateLeft),
    makeToolButton(labels.rotateRight, lucideSvg(RotateCw, 16), handlers.onRotateRight),
    canFullscreen ? el("span", { class: "rin-lightbox-divider", "aria-hidden": "true" }) : null,
    canFullscreen ? fullscreenBtn : null,
  );

  const navBtn = (dir: "prev" | "next", icon: typeof ChevronLeft, label: string, fn: () => void) =>
    el(
      "button",
      {
        type: "button",
        class: `rin-lightbox-nav rin-lightbox-nav--${dir}`,
        "aria-label": label,
        title: label,
        onClick: (ev: Event) => {
          ev.stopPropagation();
          fn();
        },
      },
      lucideSvg(icon, 22),
    );

  dialog.append(
    stage,
    topbar,
    hasMultiple ? navBtn("prev", ChevronLeft, labels.prev, handlers.onPrev) : "",
    hasMultiple ? navBtn("next", ChevronRight, labels.next, handlers.onNext) : "",
    toolbar,
  );

  return {
    dialog,
    stage,
    img,
    counterEl,
    captionEl,
    errorAltEl,
    zoomPctBtn,
    actualBtn,
    fullscreenBtn,
    fullscreenIconSlot,
    canFullscreen,
    setFullscreenUi(active: boolean) {
      fullscreenIconSlot.replaceChildren(lucideSvg(active ? Minimize : Maximize, 16));
      const title = active ? labels.exitFullscreen : labels.fullscreen;
      fullscreenBtn.title = title;
      fullscreenBtn.setAttribute("aria-label", title);
    },
  };
}
