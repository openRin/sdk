import {
  applyLightboxSvgSizing,
  buildLightboxDom,
  collectLightboxGallery,
  type LightboxItem,
} from "./lightbox-dom.ts";
import { prefersReducedMotion, runHeroClose, runHeroOpen } from "./lightbox-hero.ts";
import {
  applyRubberBand,
  clampPan,
  computeActualSizeScale,
  computePanBounds,
  isSvgImageUrl,
  type LightboxTransform,
  type PanBounds,
  resolveLightboxLabels,
  stepZoom,
  zoomAroundPoint,
} from "./lightbox-transform.ts";

export type { LightboxLabels, PanBounds } from "./lightbox-transform.ts";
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

const BOUNCE_FALLBACK_MS = 320;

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
  let closing = false;
  let suppressBackdropClick = false;
  let pointerDownOnImg = false;
  let hdPreloader: HTMLImageElement | null = null;
  let cancelHeroOpen: (() => void) | null = null;
  let bounceTimer: ReturnType<typeof setTimeout> | null = null;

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
  });
  const { dialog, stage, img } = dom;

  const stopHeroOpen = () => {
    if (!cancelHeroOpen) return;
    const fn = cancelHeroOpen;
    cancelHeroOpen = null;
    fn();
  };

  const stopBounceAnimation = () => {
    if (bounceTimer !== null) {
      clearTimeout(bounceTimer);
      bounceTimer = null;
    }
    img.classList.remove("is-animating");
  };

  const startBounceAnimation = () => {
    stopBounceAnimation();
    if (prefersReducedMotion()) return;
    img.classList.add("is-animating");
    bounceTimer = setTimeout(() => {
      bounceTimer = null;
      img.classList.remove("is-animating");
    }, BOUNCE_FALLBACK_MS);
  };

  const getCurrentPanBounds = (): PanBounds => {
    const s = state.scale || 1;
    let imgW = img.offsetWidth;
    let imgH = img.offsetHeight;
    if (!(imgW > 0 && imgH > 0)) {
      const rect = img.getBoundingClientRect();
      const quarterTurn = Math.abs(Math.round(state.rotation) % 180) === 90;
      const w = rect.width / s;
      const h = rect.height / s;
      imgW = quarterTurn ? h : w;
      imgH = quarterTurn ? w : h;
    }
    const stageRect = stage.getBoundingClientRect();
    const stageW = stageRect.width || stage.clientWidth || window.innerWidth || 0;
    const stageH = stageRect.height || stage.clientHeight || window.innerHeight || 0;
    return computePanBounds(imgW, imgH, stageW, stageH, state.scale, state.rotation);
  };

  const renderTransform = () => {
    img.style.transform = `translate3d(${state.tx}px, ${state.ty}px, 0) scale(${state.scale}) rotate(${state.rotation}deg)`;
    dom.zoomPctBtn.textContent = `${Math.round(state.scale * 100)}%`;
    dom.actualBtn.dataset.active = isActualSize ? "true" : "false";
    const actualTitle = isActualSize ? labels.fitScreen : labels.actualSize;
    dom.actualBtn.title = actualTitle;
    dom.actualBtn.setAttribute("aria-label", actualTitle);
    img.dataset.zoomed = state.scale > 1.01 ? "true" : "false";
  };

  const clampCurrentPan = (animate: boolean): boolean => {
    const bounds = getCurrentPanBounds();
    const next = clampPan(state.tx, state.ty, bounds);
    const changed = Math.abs(next.tx - state.tx) > 0.01 || Math.abs(next.ty - state.ty) > 0.01;
    if (!changed) return false;
    state = { ...state, tx: next.tx, ty: next.ty };
    if (animate) startBounceAnimation();
    renderTransform();
    return true;
  };

  function resetTransform() {
    stopHeroOpen();
    stopBounceAnimation();
    isActualSize = false;
    state = { scale: 1, tx: 0, ty: 0, rotation: 0 };
    renderTransform();
  }

  function applyZoom(nextScale: number, ox = 0, oy = 0) {
    stopHeroOpen();
    const prevScale = state.scale;
    isActualSize = false;
    state = zoomAroundPoint(state, nextScale, ox, oy);
    if (state.scale <= 1.01 && Math.abs(state.tx) < 1 && Math.abs(state.ty) < 1) {
      state = { ...state, tx: 0, ty: 0 };
      renderTransform();
      return;
    }
    if (state.scale < prevScale && clampCurrentPan(true)) return;
    renderTransform();
  }

  function toggleActualSize() {
    stopHeroOpen();
    stopBounceAnimation();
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
    stopHeroOpen();
    state = { ...state, rotation: state.rotation + delta };
    if (!clampCurrentPan(true)) renderTransform();
  }

  function goTo(nextIdx: number) {
    if (closed || closing) return;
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
      if (closed || closing || seq !== loadSeq) return;
      const rect = img.getBoundingClientRect?.();
      const collapsed =
        img.naturalWidth === 0 ||
        img.naturalHeight === 0 ||
        Boolean(rect && (rect.width < 2 || rect.height < 2));
      if (likelySvg || collapsed) applyLightboxSvgSizing(img, stage, item, true);
      stage.dataset.state = "ready";
    };
    img.onerror = () => {
      if (closed || closing || seq !== loadSeq) return;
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
        if (closed || closing || seq !== loadSeq || hdPreloader !== loader) return;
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

  const onImgTransitionEnd = (ev: Event) => {
    const prop = (ev as TransitionEvent).propertyName;
    if (!prop || prop === "transform") stopBounceAnimation();
  };

  const onWheel = (ev: WheelEvent) => {
    if (closing) return;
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
    if (closing) return;
    if (ev.target !== img && ev.target !== stage) return;
    pointerDownOnImg = ev.target === img;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 1) {
      dragStart = { x: ev.clientX, y: ev.clientY, tx: state.tx, ty: state.ty, moved: false };
      pinchStart = null;
    } else if (pointers.size === 2) {
      stopHeroOpen();
      stopBounceAnimation();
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
    if (closing || !pointers.has(ev.pointerId)) return;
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
        stopHeroOpen();
        stopBounceAnimation();
        capturePointer(ev.pointerId);
        const bounds = getCurrentPanBounds();
        state = {
          ...state,
          tx: applyRubberBand(dragStart.tx + dx, bounds.minX, bounds.maxX),
          ty: applyRubberBand(dragStart.ty + dy, bounds.minY, bounds.maxY),
        };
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
      if (!closing) clampCurrentPan(true);
    }
  };

  const onDblClick = (ev: MouseEvent) => {
    if (closing || ev.target !== img) return;
    ev.stopPropagation();
    if (state.scale > 1.05 || isActualSize) resetTransform();
    else toggleActualSize();
  };

  const onStageClick = (ev: MouseEvent) => {
    if (closing) return;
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
    if (closing) return;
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
    };
    const fn = actions[ev.key];
    if (fn) {
      ev.preventDefault();
      fn();
    }
  };

  const onResize = () => {
    if (closing || closed) return;
    clampCurrentPan(true);
  };

  const onCancel = (ev: Event) => {
    ev.preventDefault();
    close();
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
    stopHeroOpen();
    stopBounceAnimation();
    cancelHdPreload();
    pointers.clear();
    capturedPointers.clear();
    for (const [type, fn] of stageEvents) stage.removeEventListener(type, fn);
    img.removeEventListener("transitionend", onImgTransitionEnd);
    window.removeEventListener("keydown", onKeydown);
    window.removeEventListener("resize", onResize);
    dialog.removeEventListener("cancel", onCancel);
    dialog.removeEventListener("close", cleanup);
    dialog.remove();
    options.onClose?.();
  }

  function finishClose() {
    if (closed) return;
    if (dialog.open) dialog.close();
    else cleanup();
  }

  function close() {
    if (closed || closing) return;
    closing = true;
    stopHeroOpen();
    stopBounceAnimation();
    cancelHdPreload();
    pointers.clear();
    dragStart = null;
    pinchStart = null;
    delete stage.dataset.dragging;
    const sourceEl = items[index]?.sourceEl;
    runHeroClose(dialog, img, stage, sourceEl, finishClose);
  }

  for (const [type, fn, opts] of stageEvents) stage.addEventListener(type, fn, opts);
  img.addEventListener("transitionend", onImgTransitionEnd);
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("resize", onResize);
  dialog.addEventListener("cancel", onCancel);
  dialog.addEventListener("close", cleanup);

  document.body.appendChild(dialog);
  goTo(index);
  dialog.showModal();
  runHeroOpen(
    img,
    items[index]?.sourceEl,
    () => {
      if (!closed && !closing) dialog.dataset.open = "true";
    },
    (cancel) => {
      cancelHeroOpen = cancel;
    },
  );

  return { close, goTo, getIndex: () => index };
}
