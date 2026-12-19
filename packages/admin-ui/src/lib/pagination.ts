export type PaginationSlot =
  { type: "page"; page: number; key: string } | { type: "ellipsis"; key: string };

/** Clamp a raw page number into `[1, totalPages]`, falling back to `1` for invalid values. */
export function clampPage(page: number, totalPages: number): number {
  const safeTotal = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1));
  if (!Number.isFinite(page)) return 1;
  return Math.max(1, Math.min(safeTotal, Math.floor(page)));
}

/** Parse a jump input string into a clamped page number, or `null` if empty/non-numeric. */
export function parseJumpPage(raw: string, totalPages: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return clampPage(parsed, totalPages);
}

/** Build compact pagination slots (max 7 items) with leading/trailing anchors and ellipsis. */
export function buildPaginationSlots(currentPage: number, totalPages: number): PaginationSlot[] {
  const total = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1));
  const current = clampPage(currentPage, total);

  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => {
      const page = idx + 1;
      return { type: "page", page, key: `p-${page}` };
    });
  }

  const slots: PaginationSlot[] = [];
  const pushPage = (page: number) => slots.push({ type: "page", page, key: `p-${page}` });
  const pushEllipsis = (id: string) => slots.push({ type: "ellipsis", key: `e-${id}` });

  if (current <= 4) {
    for (let p = 1; p <= 5; p += 1) pushPage(p);
    pushEllipsis("end");
    pushPage(total);
    return slots;
  }

  if (current >= total - 3) {
    pushPage(1);
    pushEllipsis("start");
    for (let p = total - 4; p <= total; p += 1) pushPage(p);
    return slots;
  }

  pushPage(1);
  pushEllipsis("start");
  for (let p = current - 1; p <= current + 1; p += 1) pushPage(p);
  pushEllipsis("end");
  pushPage(total);
  return slots;
}

/** Find the nearest scrollable admin container above `el`, or `null` to fall back to `window`. */
export function findPaginationScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const canScroll = node.scrollHeight > node.clientHeight || node.scrollTop > 0;
    if (node.classList.contains("admin-main") && canScroll) {
      return node;
    }
    const style = window.getComputedStyle(node);
    if ((style.overflowY === "auto" || style.overflowY === "scroll") && canScroll) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/** Scroll the enclosing container (or window) to the top instantly without layout shift. */
export function scrollPaginationToTop(el: HTMLElement | null): void {
  if (typeof window === "undefined") return;
  const container = findPaginationScrollContainer(el);
  if (container) {
    container.scrollTo({ top: 0, behavior: "instant" });
    return;
  }
  window.scrollTo({ top: 0, behavior: "instant" });
}
