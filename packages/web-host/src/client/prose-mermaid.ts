/// <reference types="vite/client" />
import { MERMAID_DARK_VARS, MERMAID_LIGHT_VARS, MERMAID_THEME_CSS } from "./prose-mermaid-theme.ts";
import { observeViewportBatch } from "./viewport-lazy.ts";

export type MermaidApi = typeof import("mermaid").default;
export type MermaidInitConfig = Parameters<MermaidApi["initialize"]>[0];

export interface MermaidLike {
  initialize: (config: MermaidInitConfig) => void;
  render: (
    id: string,
    source: string,
  ) => Promise<{ svg: string; bindFunctions?: (element: Element) => void }>;
}

export interface MermaidEnhanceOptions {
  loadMermaid?: () => Promise<MermaidLike>;
  rootMargin?: string;
}

interface MermaidTarget {
  container: HTMLElement;
  source: string;
}

const renderedMermaidTargets: MermaidTarget[] = [];
const inFlightMermaid = new WeakSet<HTMLElement>();
let mermaidCounter = 0;
let lastDarkMode: boolean | null = null;
let themeObserver: MutationObserver | null = null;
let mermaidPromise: Promise<MermaidLike> | null = null;
let renderQueue: Promise<void> = Promise.resolve();

function isDarkMode(): boolean {
  const root = document.documentElement;
  return root.classList.contains("dark") || root.dataset.colorMode === "dark";
}

export function createMermaidConfig(dark: boolean): MermaidInitConfig {
  return {
    startOnLoad: false,
    theme: dark ? "redux-dark-color" : "redux-color",
    look: "neo",
    layout: "dagre",
    themeVariables: dark ? MERMAID_DARK_VARS : MERMAID_LIGHT_VARS,
    themeCSS: MERMAID_THEME_CSS,
    securityLevel: "strict",
    fontFamily: "inherit",
  };
}

function configureMermaid(mermaid: MermaidLike, dark: boolean): void {
  lastDarkMode = dark;
  mermaid.initialize(createMermaidConfig(dark));
}

function loadMermaid(customLoader?: () => Promise<MermaidLike>): Promise<MermaidLike> {
  if (customLoader) return customLoader();
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid")
      .then((mod) => mod.default as MermaidLike)
      .catch((err) => {
        mermaidPromise = null;
        throw err;
      });
  }
  return mermaidPromise;
}

function stripMermaidShadows(container: HTMLElement): void {
  for (const el of container.querySelectorAll("filter")) {
    el.remove();
  }
  for (const el of container.querySelectorAll("[filter]")) {
    el.removeAttribute("filter");
  }
}

async function renderDiagram(
  mermaid: MermaidLike,
  container: HTMLElement,
  source: string,
): Promise<boolean> {
  mermaidCounter += 1;
  const id = `rin-mmd-${Date.now()}-${mermaidCounter}`;
  try {
    const res = await mermaid.render(id, source);
    container.innerHTML = res.svg;
    stripMermaidShadows(container);
    res.bindFunctions?.(container);
    return true;
  } catch {
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
    return false;
  }
}

function enqueueRender(work: () => Promise<void>): Promise<void> {
  const task = renderQueue.then(work, work);
  renderQueue = task.catch(() => {});
  return task;
}

function isDetached(el: Element): boolean {
  return el.isConnected === false;
}

function pruneDisconnectedTargets(): void {
  for (let i = renderedMermaidTargets.length - 1; i >= 0; i -= 1) {
    const target = renderedMermaidTargets[i];
    if (target && isDetached(target.container)) {
      renderedMermaidTargets.splice(i, 1);
    }
  }
}

function installThemeObserver(mermaid: MermaidLike): void {
  if (themeObserver || typeof MutationObserver === "undefined") return;
  themeObserver = new MutationObserver(() => {
    const dark = isDarkMode();
    if (dark === lastDarkMode) return;
    void enqueueRender(async () => {
      const currentDark = isDarkMode();
      if (currentDark === lastDarkMode) return;
      configureMermaid(mermaid, currentDark);
      pruneDisconnectedTargets();
      for (const target of renderedMermaidTargets) {
        await renderDiagram(mermaid, target.container, target.source);
      }
    });
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-color-mode"],
  });
}

export async function renderMermaidBlocks(
  pres: readonly HTMLElement[],
  options?: MermaidEnhanceOptions,
): Promise<void> {
  const pending = pres.filter(
    (pre) => pre.dataset.rinMermaidRendered !== "1" && !inFlightMermaid.has(pre),
  );
  if (pending.length === 0) return;

  for (const pre of pending) {
    inFlightMermaid.add(pre);
  }

  return enqueueRender(async () => {
    try {
      const mermaid = await loadMermaid(options?.loadMermaid);
      const dark = isDarkMode();
      if (lastDarkMode !== dark) {
        configureMermaid(mermaid, dark);
      }
      installThemeObserver(mermaid);

      for (const pre of pending) {
        if (isDetached(pre) || pre.dataset.rinMermaidRendered === "1") continue;
        const source = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
        if (!source.trim()) continue;
        const container = document.createElement("div");
        container.className = "rin-mermaid";
        container.dataset.language = "mermaid";
        const ok = await renderDiagram(mermaid, container, source);
        if (!ok || isDetached(pre)) continue;
        pre.dataset.rinMermaidRendered = "1";
        delete pre.dataset.rinMermaidPending;
        pre.replaceWith(container);
        pruneDisconnectedTargets();
        renderedMermaidTargets.push({ container, source });
      }
    } finally {
      for (const pre of pending) {
        inFlightMermaid.delete(pre);
      }
    }
  });
}

export function enhanceMermaidBlocks(
  pres: readonly HTMLElement[],
  options?: MermaidEnhanceOptions,
): Promise<void> {
  const pending = pres.filter(
    (pre) =>
      pre.dataset.rinMermaidRendered !== "1" &&
      pre.dataset.rinMermaidPending !== "1" &&
      !inFlightMermaid.has(pre),
  );
  if (pending.length === 0) return Promise.resolve();

  if (typeof IntersectionObserver === "undefined") {
    return renderMermaidBlocks(pending, options);
  }

  for (const pre of pending) {
    pre.dataset.rinMermaidPending = "1";
  }

  observeViewportBatch(
    pending,
    (batch) => renderMermaidBlocks(batch, options),
    options?.rootMargin,
  );
  return Promise.resolve();
}

export function resetMermaidStateForTests(): void {
  renderedMermaidTargets.length = 0;
  mermaidCounter = 0;
  lastDarkMode = null;
  themeObserver?.disconnect();
  themeObserver = null;
  mermaidPromise = null;
  renderQueue = Promise.resolve();
}
