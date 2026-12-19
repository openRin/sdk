export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
  right?: number;
  bottom?: number;
}

export const HERO_OPEN_MS = 260;
export const HERO_OPEN_FALLBACK_MS = 320;
export const HERO_CLOSE_MS = 220;
export const HERO_CLOSE_FALLBACK_MS = 280;
export const FADE_CLOSE_FALLBACK_MS = 200;
export const HERO_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
}

export function isVisibleInViewport(
  el: HTMLImageElement | null | undefined,
): el is HTMLImageElement {
  if (!el || el.isConnected === false) return false;
  if (typeof el.getBoundingClientRect !== "function") return false;
  const rect = el.getBoundingClientRect();
  if (!rect || rect.width < 2 || rect.height < 2) return false;
  const right = rect.right ?? rect.left + rect.width;
  const bottom = rect.bottom ?? rect.top + rect.height;
  const vw = typeof window !== "undefined" && window.innerWidth ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" && window.innerHeight ? window.innerHeight : 768;
  if (right <= 0 || bottom <= 0 || rect.left >= vw || rect.top >= vh) return false;
  if (typeof getComputedStyle === "function") {
    try {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
    } catch {
      // Ignore synthetic elements unsupported by getComputedStyle.
    }
  }
  return true;
}

export function computeFlipTransform(sourceRect: RectLike, targetRect: RectLike): string | null {
  if (
    !sourceRect ||
    !targetRect ||
    sourceRect.width < 2 ||
    sourceRect.height < 2 ||
    targetRect.width < 2 ||
    targetRect.height < 2
  ) {
    return null;
  }
  const sourceCx = sourceRect.left + sourceRect.width / 2;
  const sourceCy = sourceRect.top + sourceRect.height / 2;
  const targetCx = targetRect.left + targetRect.width / 2;
  const targetCy = targetRect.top + targetRect.height / 2;
  const dx = sourceCx - targetCx;
  const dy = sourceCy - targetCy;
  const sx = sourceRect.width / targetRect.width;
  const sy = sourceRect.height / targetRect.height;
  const scale = Math.max(0.05, Math.min(4, Math.min(sx, sy)));
  return `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
}

export function measureUntransformedRect(img: HTMLImageElement): RectLike {
  const prevTransition = img.style.transition;
  const prevTransform = img.style.transform;
  img.style.transition = "none";
  img.style.transform = "translate3d(0px, 0px, 0) scale(1) rotate(0deg)";
  const rect = img.getBoundingClientRect();
  img.style.transform = prevTransform;
  img.style.transition = prevTransition;
  return rect;
}

export function forceReflow(el: HTMLElement): void {
  void el.offsetWidth;
}

export function runHeroOpen(
  img: HTMLImageElement,
  sourceEl: HTMLImageElement | null | undefined,
  onStart: () => void,
  onRegisterCancel: (cancel: () => void) => void,
): void {
  if (prefersReducedMotion() || !isVisibleInViewport(sourceEl)) {
    requestAnimationFrame(onStart);
    return;
  }
  const flip = computeFlipTransform(sourceEl.getBoundingClientRect(), img.getBoundingClientRect());
  if (!flip) {
    requestAnimationFrame(onStart);
    return;
  }

  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (done) return;
    done = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    img.removeEventListener("transitionend", onEnd);
    img.style.transition = "";
  };

  const onEnd = (ev: Event) => {
    const prop = (ev as TransitionEvent).propertyName;
    if (!prop || prop === "transform") cleanup();
  };

  img.style.transition = "none";
  img.style.transform = flip;
  forceReflow(img);
  onRegisterCancel(cleanup);

  requestAnimationFrame(() => {
    if (done) return;
    onStart();
    img.style.transition = `transform ${HERO_OPEN_MS}ms ${HERO_EASING}, opacity 150ms ease`;
    img.style.transform = "translate3d(0px, 0px, 0) scale(1) rotate(0deg)";
    img.addEventListener("transitionend", onEnd);
    timer = setTimeout(cleanup, HERO_OPEN_FALLBACK_MS);
  });
}

export function runHeroClose(
  dialog: HTMLDialogElement,
  img: HTMLImageElement,
  stage: HTMLElement,
  sourceEl: HTMLImageElement | null | undefined,
  onFinish: () => void,
): () => void {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let targetEl: HTMLElement = dialog;

  const finish = () => {
    if (done) return;
    done = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    targetEl.removeEventListener("transitionend", onEnd);
    onFinish();
  };

  const onEnd = (ev: Event) => {
    const prop = (ev as TransitionEvent).propertyName;
    if (targetEl === img && (!prop || prop === "transform")) finish();
    else if (targetEl === dialog && (!prop || prop === "opacity")) finish();
  };

  if (prefersReducedMotion()) {
    finish();
    return finish;
  }

  const canFlip = stage.dataset.state === "ready" && isVisibleInViewport(sourceEl);
  const flip = canFlip
    ? computeFlipTransform(sourceEl.getBoundingClientRect(), measureUntransformedRect(img))
    : null;

  if (flip) {
    dialog.dataset.closingMode = "hero";
    delete dialog.dataset.open;
    dialog.dataset.closing = "true";
    targetEl = img;
    forceReflow(img);
    img.style.transition = `transform ${HERO_CLOSE_MS}ms ${HERO_EASING}, box-shadow ${HERO_CLOSE_MS}ms ease`;
    img.style.transform = flip;
    img.addEventListener("transitionend", onEnd);
    timer = setTimeout(finish, HERO_CLOSE_FALLBACK_MS);
    return finish;
  }

  delete dialog.dataset.closingMode;
  delete dialog.dataset.open;
  dialog.dataset.closing = "true";
  dialog.addEventListener("transitionend", onEnd);
  timer = setTimeout(finish, FADE_CLOSE_FALLBACK_MS);
  return finish;
}
