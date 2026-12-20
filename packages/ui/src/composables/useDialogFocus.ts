export const DIALOG_FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "audio[controls]",
  "video[controls]",
  "details > summary:first-of-type",
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable=""]',
  '[contenteditable="true"]',
].join(", ");

export interface FocusableTarget {
  focus: (options?: FocusOptions) => void;
  isConnected?: boolean;
}

function hasAttr(el: HTMLElement, name: string): boolean {
  return typeof el.hasAttribute === "function"
    ? el.hasAttribute(name)
    : el.getAttribute(name) !== null;
}

export function isFocusableTarget(el: unknown): el is FocusableTarget {
  if (!el || typeof el !== "object") return false;
  if (typeof HTMLElement !== "undefined") {
    return (
      el instanceof HTMLElement || (typeof SVGElement !== "undefined" && el instanceof SVGElement)
    );
  }
  return typeof (el as { focus?: unknown }).focus === "function";
}

/** Capture the currently focused element before opening a modal layer. */
export function captureActiveElement(): FocusableTarget | null {
  if (typeof document === "undefined") return null;
  return isFocusableTarget(document.activeElement) ? document.activeElement : null;
}

/** Restore focus to the element that triggered the modal, if still connected. */
export function restoreFocus(target: FocusableTarget | null): void {
  if (!target) return;
  if (typeof target.isConnected === "boolean" && !target.isConnected) return;
  target.focus({ preventScroll: true });
}

function isElementFocusable(el: HTMLElement, root: HTMLElement): boolean {
  if (hasAttr(el, "disabled")) return false;
  if ("disabled" in el && (el as HTMLButtonElement).disabled === true) return false;
  if (el.tagName === "INPUT" && (el as HTMLInputElement).type === "hidden") return false;

  if (typeof el.matches === "function") {
    try {
      if (el.matches(":disabled")) return false;
    } catch {
      // Ignore selector errors in minimal DOM test doubles
    }
  }

  const tabindexAttr = el.getAttribute("tabindex");
  if (tabindexAttr !== null) {
    const parsed = Number(tabindexAttr);
    if (Number.isNaN(parsed) || parsed < 0) return false;
  } else if (typeof el.tabIndex === "number" && el.tabIndex < 0) {
    return false;
  }

  let cur: HTMLElement | null = el;
  while (cur) {
    if (hasAttr(cur, "hidden") || hasAttr(cur, "inert")) return false;
    if (cur.getAttribute("aria-hidden") === "true") return false;
    if (
      typeof getComputedStyle === "function" &&
      typeof Element !== "undefined" &&
      cur instanceof Element
    ) {
      const style = getComputedStyle(cur);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    if (cur === root) break;
    cur = cur.parentElement;
  }

  return true;
}

/** Collect keyboard-tabbable descendants inside a dialog container in DOM order. */
export function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR));
  return candidates.filter((el) => isElementFocusable(el, root));
}

function findAdjacentFocusable(
  focusables: readonly HTMLElement[],
  active: HTMLElement,
  direction: "next" | "prev",
): HTMLElement | null {
  if (typeof active.compareDocumentPosition !== "function") {
    return null;
  }
  const DOCUMENT_POSITION_PRECEDING = 2;
  const DOCUMENT_POSITION_FOLLOWING = 4;
  if (direction === "next") {
    for (const candidate of focusables) {
      if (active.compareDocumentPosition(candidate) & DOCUMENT_POSITION_FOLLOWING) {
        return candidate;
      }
    }
    return null;
  }
  for (let i = focusables.length - 1; i >= 0; i -= 1) {
    const candidate = focusables[i]!;
    if (active.compareDocumentPosition(candidate) & DOCUMENT_POSITION_PRECEDING) {
      return candidate;
    }
  }
  return null;
}

/** Trap Tab and Shift+Tab keyboard navigation within the active dialog container. */
export function trapDialogFocus(event: KeyboardEvent, container: HTMLElement | null): boolean {
  if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || !container) {
    return false;
  }

  const focusables = getFocusableElements(container);
  if (focusables.length === 0) {
    event.preventDefault();
    container.focus({ preventScroll: true });
    return true;
  }

  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active =
    typeof document !== "undefined" && isFocusableTarget(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;

  if (!active || active === container || !container.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return true;
  }

  if (event.shiftKey) {
    if (active === first) {
      event.preventDefault();
      last.focus();
      return true;
    }
    if (!focusables.includes(active)) {
      const prev = findAdjacentFocusable(focusables, active, "prev");
      if (!prev) {
        event.preventDefault();
        last.focus();
        return true;
      }
    }
    return false;
  }

  if (active === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  if (!focusables.includes(active)) {
    const next = findAdjacentFocusable(focusables, active, "next");
    if (!next) {
      event.preventDefault();
      first.focus();
      return true;
    }
  }
  return false;
}
