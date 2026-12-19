import {
  applyLightboxSvgSizing,
  buildLightboxDom,
  collectLightboxGallery,
  type LightboxItem,
} from "./lightbox-dom.ts";
import {
  computeActualSizeScale,
  isSvgImageUrl,
  type LightboxTransform,
  resolveLightboxLabels,
  stepZoom,
  zoomAroundPoint,
} from "./lightbox-transform.ts";

export type { LightboxLabels } from "./lightbox-transform.ts";
export { collectLightboxGallery, type LightboxItem };

export interface LightboxOptions {
  labels?: Partial<import("./lightbox-transform.ts").LightboxLabels>;
  lang?: string;
  onClose?: () => void;
}

export interface LightboxHandle {
  close: () => void;
  goTo: (index: number) => void;
  getIndex: () => number;
}

export function openLightbox(
  items: readonly LightboxItem[],
  initialIndex = 0,
  options: LightboxOptions = {},
): LightboxHandle {
  if (items.length === 0) {
    return { close: () => {}, goTo: () => {}, getIndex: () => 0 };
  }

  const labels = resolveLightboxLabels(
    options.lang ?? document.documentElement?.lang,
    options.labels,
  );
  const hasMultiple = items.length > 1;
  let index = ((initialIndex % items.length) + items.length) % items.length;
  let state: LightboxTransform = { scale: 1, tx: 0, ty: 0, rotation: 0 };
  let isActualSize = false;
  let loadSeq = 0;
  let closed = false;
  let suppressBackdropClick = false;
  let pointerDownOnImg = false;
  let enteredFullscreen = false;
  let hdPreloader: HTMLImageElement | null = null;

  const cancelHdPreload = () => {
    if (!hdPreloader) return;
    hdPreloader.onload = null;
    hdPreloader.onerror = null;
    hdPreloader = null;
  };

  const pointers = new Map<number, { x: number; y: number }>();
  const capturedPointers = new Set<number>();
  let dragStart: { x: number; y: number; tx: number; ty: number; moved: boolean } | null = null;
  let pinchStart: {
    dist: number;
    scale: number;
    tx: number;
    ty: number;
    cx: number;
    cy: number;
  } | null = null;

  const dom = buildLightboxDom(labels, hasMultiple, {
    onClose: () => close(),
    onPrev: () => goTo(index - 1),
    onNext: () => goTo(index + 1),
    onZoomIn: () => applyZoom(stepZoom(state.scale, "in")),
    onZoomOut: () => applyZoom(stepZoom(state.scale, "out")),
    onReset: () => resetTransform(),
    onToggleActual: () => toggleActualSize(),
    onRotateLeft: () => rotateBy(-90),
    onRotateRight: () => rotateBy(90),
    onToggleFullscreen: () => toggleFullscreen(),
  });
  const { dialog, stage, img } = dom;

  function renderTransform() {
    img.style.transform = `translate3d(${state.tx}px, ${state.ty}px, 0) scale(${state.scale}) rotate(${state.rotation}deg)`;
    dom.zoomPctBtn.textContent = `${Math.round(state.scale * 100)}%`;
    dom.actualBtn.dataset.active = isActualSize ? "true" : "false";
    const actualTitle = isActualSize ? labels.fitScreen : labels.actualSize;
    dom.actualBtn.title = actualTitle;
    dom.actualBtn.setAttribute("aria-label", actualTitle);
    img.dataset.zoomed = state.scale > 1.01 ? "true" : "false";
  }

  function resetTransform() {
    isActualSize = false;
    state = { scale: 1, tx: 0, ty: 0, rotation: 0 };
    renderTransform();
  }

  function applyZoom(nextScale: number, ox = 0, oy = 0) {
    isActualSize = false;
    state = zoomAroundPoint(state, nextScale, ox, oy);
    if (state.scale <= 1.01 && Math.abs(state.tx) < 1 && Math.abs(state.ty) < 1) {
      state = { ...state, tx: 0, ty: 0 };
    }
    renderTransform();
  }

  function toggleActualSize() {
    if (isActualSize) {
      isActualSize = false;
      state = { ...state, scale: 1, tx: 0, ty: 0 };
      renderTransform();
      return;
    }
    const rect = img.getBoundingClientRect();
    const baseW = rect.width / (state.scale || 1);
    const baseH = rect.height / (state.scale || 1);
    isActualSize = true;
    state = {
      ...state,
      scale: computeActualSizeScale(img.naturalWidth, img.naturalHeight, baseW, baseH),
      tx: 0,
      ty: 0,
    };
    renderTransform();
  }

  function rotateBy(delta: number) {
    state = { ...state, rotation: state.rotation + delta };
    renderTransform();
  }

  type FullscreenDoc = Document & {
    webkitFullscreenElement?: Element | null;
    webkitExitFullscreen?: () => Promise<void> | void;
  };
  type FullscreenEl = HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };

  const getFullscreenElement = (): Element | null => {
    const doc = document as FullscreenDoc;
    return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  };

  const requestRootFullscreen = () => {
    const docEl = document.documentElement as FullscreenEl | null;
    const req = docEl?.requestFullscreen ?? docEl?.webkitRequestFullscreen;
    if (!req) return;
    enteredFullscreen = true;
    Promise.resolve(req.call(docEl)).catch(() => {
      enteredFullscreen = false;
    });
  };

  const exitRootFullscreen = () => {
    const doc = document as FullscreenDoc;
    const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen;
    enteredFullscreen = false;
    if (!exit) return;
    Promise.resolve(exit.call(doc)).catch(() => {});
  };

  function toggleFullscreen() {
    if (!dom.canFullscreen) return;
    if (getFullscreenElement()) exitRootFullscreen();
    else requestRootFullscreen();
  }

  const syncFullscreenUi = () => {
    const active = Boolean(getFullscreenElement());
    if (!active) enteredFullscreen = false;
    dom.setFullscreenUi(active);
  };

  function goTo(nextIdx: number) {
    cancelHdPreload();
    index = ((nextIdx % items.length) + items.length) % items.length;
    const item = items[index]!;
    const seq = ++loadSeq;
    const hasPreview = Boolean(item.previewSrc && item.previewSrc !== item.src);
    const initialSrc = hasPreview ? item.previewSrc! : item.src;
    const likelySvg = Boolean(item.isSvg || isSvgImageUrl(item.src) || isSvgImageUrl(initialSrc));
    resetTransform();
    dom.counterEl.textContent = hasMultiple ? `${index + 1} / ${items.length}` : "";
    dom.counterEl.hidden = !hasMultiple;
    dom.captionEl.textContent = item.caption || item.alt || "";
    dom.captionEl.hidden = !dom.captionEl.textContent;
    dom.errorAltEl.textContent = item.alt || "";
    dom.errorAltEl.hidden = !item.alt;
    img.alt = item.alt ?? "";
    applyLightboxSvgSizing(img, stage, item, likelySvg);
    stage.dataset.state = "loading";
    let fellBackToOriginal = false;
    img.onload = () => {
      if (closed || seq !== loadSeq) return;
      const rect = img.getBoundingClientRect?.();
      const collapsed =
        img.naturalWidth === 0 ||
        img.naturalHeight === 0 ||
        Boolean(rect && (rect.width < 2 || rect.height < 2));
      if (likelySvg || collapsed) applyLightboxSvgSizing(img, stage, item, true);
      stage.dataset.state = "ready";
    };
    img.onerror = () => {
      if (closed || seq !== loadSeq) return;
      if (hasPreview && !fellBackToOriginal) {
        fellBackToOriginal = true;
        cancelHdPreload();
        img.src = item.src;
        return;
      }
      stage.dataset.state = "error";
    };
    img.src = initialSrc;
    if (img.complete && img.naturalWidth > 0) {
      if (likelySvg) applyLightboxSvgSizing(img, stage, item, true);
      stage.dataset.state = "ready";
    }
    if (hasPreview) {
      const loader = new Image();
      hdPreloader = loader;
      loader.onload = () => {
        if (closed || seq !== loadSeq || hdPreloader !== loader) return;
        hdPreloader = null;
        fellBackToOriginal = true;
        img.src = item.src;
      };
      loader.onerror = () => {
        if (hdPreloader === loader) hdPreloader = null;
      };
      loader.src = item.src;
    }
  }

  const onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    const rect = stage.getBoundingClientRect();
    applyZoom(
      stepZoom(state.scale, ev.deltaY < 0 ? "in" : "out"),
      ev.clientX - (rect.left + rect.width / 2),
      ev.clientY - (rect.top + rect.height / 2),
    );
  };

  const capturePointer = (pointerId: number) => {
    if (capturedPointers.has(pointerId)) return;
    try {
      stage.setPointerCapture?.(pointerId);
      capturedPointers.add(pointerId);
    } catch {
      // Ignore invalid pointer capture state in synthetic/cancelled pointer events.
    }
  };

  const onPointerDown = (ev: PointerEvent) => {
    if (ev.target !== img && ev.target !== stage) return;
    pointerDownOnImg = ev.target === img;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 1) {
      dragStart = { x: ev.clientX, y: ev.clientY, tx: state.tx, ty: state.ty, moved: false };
      pinchStart = null;
    } else if (pointers.size === 2) {
      for (const id of pointers.keys()) capturePointer(id);
      const [a, b] = Array.from(pointers.values());
      const rect = stage.getBoundingClientRect();
      pinchStart = {
        dist: Math.hypot(b!.x - a!.x, b!.y - a!.y) || 1,
        scale: state.scale,
        tx: state.tx,
        ty: state.ty,
        cx: (a!.x + b!.x) / 2 - (rect.left + rect.width / 2),
        cy: (a!.y + b!.y) / 2 - (rect.top + rect.height / 2),
      };
      dragStart = null;
    }
  };

  const onPointerMove = (ev: PointerEvent) => {
    if (!pointers.has(ev.pointerId)) return;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 2 && pinchStart) {
      const [a, b] = Array.from(pointers.values());
      const ratio = (Math.hypot(b!.x - a!.x, b!.y - a!.y) || 1) / pinchStart.dist;
      isActualSize = false;
      state = zoomAroundPoint(
        { ...state, scale: pinchStart.scale, tx: pinchStart.tx, ty: pinchStart.ty },
        pinchStart.scale * ratio,
        pinchStart.cx,
        pinchStart.cy,
      );
      suppressBackdropClick = true;
      renderTransform();
    } else if (dragStart) {
      const dx = ev.clientX - dragStart.x;
      const dy = ev.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 5) {
        dragStart.moved = true;
        suppressBackdropClick = true;
      }
      if (dragStart.moved && state.scale > 1.01) {
        capturePointer(ev.pointerId);
        state = { ...state, tx: dragStart.tx + dx, ty: dragStart.ty + dy };
        stage.dataset.dragging = "true";
        renderTransform();
      }
    }
  };

  const onPointerUp = (ev: PointerEvent) => {
    pointers.delete(ev.pointerId);
    if (capturedPointers.delete(ev.pointerId)) {
      try {
        stage.releasePointerCapture?.(ev.pointerId);
      } catch {
        // Ignore already-released pointers.
      }
    }
    if (pointers.size < 2) pinchStart = null;
    if (pointers.size === 0) {
      dragStart = null;
      delete stage.dataset.dragging;
    }
  };

  const onDblClick = (ev: MouseEvent) => {
    if (ev.target !== img) return;
    ev.stopPropagation();
    if (state.scale > 1.05 || isActualSize) resetTransform();
    else toggleActualSize();
  };

  const onStageClick = (ev: MouseEvent) => {
    const wasOnImg = pointerDownOnImg;
    pointerDownOnImg = false;
    if (suppressBackdropClick) {
      suppressBackdropClick = false;
      return;
    }
    if (wasOnImg || ev.target === img) return;
    if (ev.target === stage || ev.target === dialog) close();
  };

  const onKeydown = (ev: KeyboardEvent) => {
    const actions: Record<string, (() => void) | undefined> = {
      ArrowLeft: hasMultiple ? () => goTo(index - 1) : undefined,
      ArrowRight: hasMultiple ? () => goTo(index + 1) : undefined,
      "+": () => applyZoom(stepZoom(state.scale, "in")),
      "=": () => applyZoom(stepZoom(state.scale, "in")),
      "-": () => applyZoom(stepZoom(state.scale, "out")),
      "0": resetTransform,
      "1": toggleActualSize,
      r: () => rotateBy(90),
      R: () => rotateBy(-90),
      f: dom.canFullscreen ? toggleFullscreen : undefined,
      F: dom.canFullscreen ? toggleFullscreen : undefined,
    };
    const fn = actions[ev.key];
    if (fn) {
      ev.preventDefault();
      fn();
    }
  };

  const stageEvents: Array<[string, EventListenerOrEventListenerObject, AddEventListenerOptions?]> =
    [
      ["wheel", onWheel as EventListener, { passive: false }],
      ["pointerdown", onPointerDown as EventListener],
      ["pointermove", onPointerMove as EventListener],
      ["pointerup", onPointerUp as EventListener],
      ["pointercancel", onPointerUp as EventListener],
      ["dblclick", onDblClick as EventListener],
      ["click", onStageClick as EventListener],
    ];

  function cleanup() {
    if (closed) return;
    closed = true;
    cancelHdPreload();
    pointers.clear();
    capturedPointers.clear();
    for (const [type, fn] of stageEvents) stage.removeEventListener(type, fn);
    window.removeEventListener("keydown", onKeydown);
    document.removeEventListener("fullscreenchange", syncFullscreenUi);
    document.removeEventListener("webkitfullscreenchange", syncFullscreenUi);
    if (enteredFullscreen && getFullscreenElement()) exitRootFullscreen();
    dialog.remove();
    options.onClose?.();
  }

  function close() {
    if (closed) return;
    if (dialog.open) dialog.close();
    else cleanup();
  }

  for (const [type, fn, opts] of stageEvents) stage.addEventListener(type, fn, opts);
  window.addEventListener("keydown", onKeydown);
  document.addEventListener("fullscreenchange", syncFullscreenUi);
  document.addEventListener("webkitfullscreenchange", syncFullscreenUi);
  dialog.addEventListener("close", cleanup);

  document.body.appendChild(dialog);
  goTo(index);
  dialog.showModal();
  requestAnimationFrame(() => {
    if (!closed) dialog.dataset.open = "true";
  });

  return { close, goTo, getIndex: () => index };
}
