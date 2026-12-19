import { Maximize2, X } from "lucide";
import { el, lucideSvg } from "./dom-helpers.ts";

export interface TableViewerLabels {
  expand: string;
  close: string;
  title: string;
}

export interface TableViewerOptions {
  labels?: Partial<TableViewerLabels>;
  lang?: string;
  onClose?: () => void;
}

export interface TableViewerHandle {
  close: () => void;
}

const LABELS_EN: TableViewerLabels = {
  expand: "Expand table",
  close: "Close (Esc)",
  title: "Table preview",
};

const LABELS_ZH_CN: TableViewerLabels = {
  expand: "全屏查看表格",
  close: "关闭 (Esc)",
  title: "表格全屏预览",
};

const LABELS_ZH_TW: TableViewerLabels = {
  expand: "全螢幕檢視表格",
  close: "關閉 (Esc)",
  title: "表格全螢幕預覽",
};

const LABELS_JA: TableViewerLabels = {
  expand: "テーブルを全画面表示",
  close: "閉じる (Esc)",
  title: "テーブルプレビュー",
};

export function resolveTableViewerLabels(
  lang?: string,
  overrides?: Partial<TableViewerLabels>,
): TableViewerLabels {
  const normalized = (lang ?? "").trim().toLowerCase();
  let base = LABELS_EN;
  if (
    normalized.startsWith("zh-tw") ||
    normalized.startsWith("zh-hk") ||
    normalized === "zh-hant"
  ) {
    base = LABELS_ZH_TW;
  } else if (normalized.startsWith("zh")) {
    base = LABELS_ZH_CN;
  } else if (normalized.startsWith("ja")) {
    base = LABELS_JA;
  }
  return overrides ? { ...base, ...overrides } : base;
}

function sanitizeClonedTable(root: HTMLElement): void {
  const stack: Element[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const attrs = Array.from(node.attributes ?? []);
    for (const attr of attrs) {
      if (attr.name.toLowerCase().startsWith("on")) {
        node.removeAttribute(attr.name);
      }
    }
    const children = Array.from(node.children ?? []);
    for (const child of children) {
      const tag = child.tagName?.toLowerCase();
      if (tag === "script" || tag === "iframe" || tag === "object" || tag === "embed") {
        child.remove();
        continue;
      }
      stack.push(child);
    }
  }
}

function getTableMeta(table: HTMLTableElement): { caption: string; dims: string } {
  const caption = table.querySelector?.("caption")?.textContent?.trim() ?? "";
  const rows = table.querySelectorAll?.("tr") ?? [];
  const rowCount = rows.length;
  let colCount = 0;
  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i]?.children?.length ?? 0;
    if (cells > colCount) colCount = cells;
  }
  const dims = rowCount > 0 && colCount > 0 ? `${rowCount} × ${colCount}` : "";
  return { caption, dims };
}

export function openTableViewer(
  table: HTMLTableElement,
  options: TableViewerOptions = {},
): TableViewerHandle {
  const labels = resolveTableViewerLabels(
    options.lang ?? document.documentElement?.lang,
    options.labels,
  );
  const previousFocus =
    typeof document.activeElement === "object" && document.activeElement
      ? (document.activeElement as HTMLElement)
      : null;

  const cloned = table.cloneNode(true) as HTMLTableElement;
  cloned.removeAttribute("data-rin-table-enhanced");
  cloned.style.width = "";
  cloned.style.maxWidth = "";
  sanitizeClonedTable(cloned);

  const { caption, dims } = getTableMeta(table);
  const titleText = caption || labels.title;

  let closed = false;
  const dialog = el("dialog", { class: "rin-table-dialog", "aria-modal": "true" });

  const closeBtn = el(
    "button",
    {
      type: "button",
      class: "rin-table-close-btn",
      "aria-label": labels.close,
      title: labels.close,
      onClick: (ev: Event) => {
        ev.stopPropagation();
        close();
      },
    },
    lucideSvg(X, 18),
  );

  const header = el(
    "div",
    { class: "rin-table-modal-header" },
    el(
      "div",
      { class: "rin-table-modal-meta" },
      el("span", { class: "rin-table-modal-title" }, titleText),
      dims ? el("span", { class: "rin-table-modal-dims" }, dims) : null,
    ),
    closeBtn,
  );

  const body = el("div", { class: "rin-table-modal-body" }, cloned);
  const modal = el(
    "div",
    {
      class: "rin-table-modal",
      onClick: (ev: Event) => ev.stopPropagation(),
    },
    header,
    body,
  );

  dialog.append(modal);

  const prevOverflow = document.body.style?.overflow ?? "";
  if (document.body.style) {
    document.body.style.overflow = "hidden";
  }

  function cleanup() {
    if (closed) return;
    closed = true;
    dialog.removeEventListener("click", onBackdropClick);
    dialog.removeEventListener("close", cleanup);
    if (document.body.style) {
      document.body.style.overflow = prevOverflow;
    }
    dialog.remove();
    try {
      previousFocus?.focus?.();
    } catch {
      // Ignore focus restore errors if trigger unmounted.
    }
    options.onClose?.();
  }

  function close() {
    if (closed) return;
    if (dialog.open && typeof dialog.close === "function") dialog.close();
    else cleanup();
  }

  const onBackdropClick = (ev: Event) => {
    if (ev.target === dialog) close();
  };

  dialog.addEventListener("click", onBackdropClick);
  dialog.addEventListener("close", cleanup);

  document.body.append(dialog);
  if (typeof dialog.showModal === "function") {
    dialog.showModal();
  } else {
    dialog.setAttribute("open", "");
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (!closed) dialog.dataset.open = "true";
    });
  } else {
    dialog.dataset.open = "true";
  }

  return { close };
}

export function enhanceProseTables(root: ParentNode, options: TableViewerOptions = {}): void {
  const labels = resolveTableViewerLabels(
    options.lang ?? document.documentElement?.lang,
    options.labels,
  );
  const tables = Array.from(root.querySelectorAll<HTMLTableElement>("table"));
  for (const table of tables) {
    if (table.dataset.rinTableEnhanced === "1") continue;
    if (table.closest?.(".rin-table-dialog, .rin-table-block")) continue;
    table.dataset.rinTableEnhanced = "1";

    const parent = table.parentNode;
    if (!parent) continue;

    const block = el("div", { class: "rin-table-block" });
    const scroll = el("div", { class: "rin-table-scroll" });
    const expandBtn = el(
      "button",
      {
        type: "button",
        class: "rin-table-expand-btn",
        "aria-label": labels.expand,
        title: labels.expand,
        onClick: (ev: Event) => {
          ev.preventDefault();
          ev.stopPropagation();
          openTableViewer(table, {
            ...options,
            labels,
          });
        },
      },
      lucideSvg(Maximize2, 14),
    );

    parent.insertBefore(block, table);
    scroll.append(table);
    block.append(scroll, expandBtn);
  }
}
