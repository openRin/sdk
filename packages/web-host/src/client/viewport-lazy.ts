export const VIEWPORT_LAZY_ROOT_MARGIN = "300px 0px";

export function observeViewportBatch<T extends Element>(
  elements: readonly T[],
  onBatch: (batch: T[]) => void | Promise<void>,
  rootMargin = VIEWPORT_LAZY_ROOT_MARGIN,
): (() => void) | null {
  if (elements.length === 0) return null;
  if (typeof IntersectionObserver === "undefined") {
    void onBatch([...elements]);
    return null;
  }

  const remaining = new Set<T>(elements);
  let queued: T[] = [];
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    if (queued.length === 0) return;
    const batch = queued;
    queued = [];
    void onBatch(batch);
  };

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const target = entry.target as T;
        if (!remaining.delete(target)) continue;
        observer.unobserve(target);
        queued.push(target);
      }
      if (queued.length > 0 && !scheduled) {
        scheduled = true;
        queueMicrotask(flush);
      }
      if (remaining.size === 0) {
        observer.disconnect();
      }
    },
    { rootMargin },
  );

  for (const el of remaining) {
    observer.observe(el);
  }

  return () => observer.disconnect();
}

export function observeFirstViewportHit(
  elements: readonly Element[],
  onHit: () => void | Promise<void>,
  rootMargin = VIEWPORT_LAZY_ROOT_MARGIN,
): (() => void) | null {
  if (elements.length === 0) return null;
  if (typeof IntersectionObserver === "undefined") {
    void onHit();
    return null;
  }

  let triggered = false;
  const observer = new IntersectionObserver(
    (entries) => {
      if (triggered) return;
      if (!entries.some((entry) => entry.isIntersecting)) return;
      triggered = true;
      observer.disconnect();
      void onHit();
    },
    { rootMargin },
  );

  for (const el of elements) {
    observer.observe(el);
  }

  return () => observer.disconnect();
}
