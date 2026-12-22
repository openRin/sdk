import { decodeLiveCode } from "@openrin/markdown/browser";

export const MIN_LIVE_HEIGHT = 48;
export const MAX_LIVE_HEIGHT = 2400;
const DEFAULT_LIVE_HEIGHT = 200;
const RESIZE_DEADBAND_PX = 1;

export const FORWARDED_CSS_VARS = [
  "--rin-bg",
  "--rin-surface",
  "--rin-surface-subtle",
  "--rin-surface-muted",
  "--rin-code-bg",
  "--rin-code-fg",
  "--rin-border",
  "--rin-text",
  "--rin-text-muted",
  "--rin-accent",
  "--rin-accent-foreground",
  "--rin-danger",
  "--rin-success",
  "--rin-warning",
  "--rin-radius-sm",
  "--rin-radius-md",
  "--rin-radius-lg",
  "--rin-shadow-sm",
] as const;

const FALLBACK_MONO_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
const FALLBACK_SANS_FONT =
  'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

const FULL_DOC_RE = /^\s*(?:<!doctype\s+html|<html[\s>])/i;
const HEAD_OPEN_RE = /<head(?:\s[^>]*)?>/i;
const HTML_OPEN_RE = /<html(?:\s[^>]*)?>/i;

export interface HostThemeSnapshot {
  dark: boolean;
  theme: "dark" | "light";
  vars: Record<string, string>;
}

interface MountedLiveEntry {
  id: string;
  container: HTMLElement;
  stage: HTMLElement;
  iframe: HTMLIFrameElement;
  lastHeight: number;
}

const activeEntries = new Map<string, MountedLiveEntry>();
let liveCounter = 0;
let messageListenerBound = false;
let themeObserver: MutationObserver | null = null;

function clampHeight(raw: number): number | null {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.min(MAX_LIVE_HEIGHT, Math.max(MIN_LIVE_HEIGHT, Math.ceil(raw)));
}

function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function isDarkMode(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  return (
    root.classList.contains("dark") ||
    root.dataset.theme === "dark" ||
    root.dataset.colorMode === "dark"
  );
}

export function readHostTheme(): HostThemeSnapshot {
  const dark = isDarkMode();
  const vars: Record<string, string> = {};

  if (typeof window !== "undefined" && typeof getComputedStyle === "function") {
    const rootStyle = getComputedStyle(document.documentElement);
    for (const name of FORWARDED_CSS_VARS) {
      const val = rootStyle.getPropertyValue(name)?.trim();
      if (val) vars[name] = val;
    }
    const bodyStyle = document.body ? getComputedStyle(document.body) : rootStyle;
    const sans = bodyStyle.fontFamily?.trim();
    vars["--rin-font-sans"] = sans || FALLBACK_SANS_FONT;
    const mono = rootStyle.getPropertyValue("--rin-font-mono")?.trim();
    vars["--rin-font-mono"] = mono || FALLBACK_MONO_FONT;
  } else {
    vars["--rin-font-sans"] = FALLBACK_SANS_FONT;
    vars["--rin-font-mono"] = FALLBACK_MONO_FONT;
  }

  return { dark, theme: dark ? "dark" : "light", vars };
}

function buildVarsCss(vars: Record<string, string>, dark: boolean): string {
  const decls = Object.entries(vars).map(([k, v]) => `${k}: ${v};`);
  decls.push(`color-scheme: ${dark ? "dark" : "light"};`);
  return `:root { ${decls.join(" ")} }`;
}

export interface BuildLiveSrcdocOptions {
  id: string;
  dark: boolean;
  vars: Record<string, string>;
}

/**
 * Wrap an HTML snippet (or inject bridge assets into a full HTML document)
 * with host CSS variables, live theme synchronization, `window.rin`, and
 * `ResizeObserver` + `postMessage` auto-height reporting.
 */
export function buildLiveSrcdoc(rawCode: string, opts: BuildLiveSrcdocOptions): string {
  const theme = opts.dark ? "dark" : "light";
  const isFullDoc = FULL_DOC_RE.test(rawCode);
  const baseCss = isFullDoc
    ? `${buildVarsCss(opts.vars, opts.dark)}
html, body { height: auto; min-height: 0; overflow-x: hidden; }`
    : `${buildVarsCss(opts.vars, opts.dark)}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--rin-text, ${opts.dark ? "#f4f4f5" : "#18181b"});
  font-family: var(--rin-font-sans);
  height: auto;
  min-height: 0;
  overflow-x: hidden;
}`;

  const bridgeScript = `(function(){
  var id = ${escapeJsonForScript(opts.id)};
  var currentTheme = ${escapeJsonForScript(theme)};
  var listeners = [];
  var lastHeight = -1;
  var rafId = 0;

  function applyTheme(nextTheme, nextVars) {
    currentTheme = nextTheme === "dark" ? "dark" : "light";
    var root = document.documentElement;
    root.classList.toggle("dark", currentTheme === "dark");
    root.setAttribute("data-theme", currentTheme);
    root.setAttribute("data-color-mode", currentTheme);
    root.style.colorScheme = currentTheme;
    if (nextVars && typeof nextVars === "object") {
      var keys = Object.keys(nextVars);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        root.style.setProperty(k, String(nextVars[k]));
      }
    }
  }

  function measureHeight() {
    var rootEl = document.getElementById("rin-live-root");
    if (rootEl) {
      return Math.ceil(rootEl.getBoundingClientRect().height);
    }
    var bodyH = document.body ? document.body.scrollHeight : 0;
    var docH = document.documentElement ? document.documentElement.scrollHeight : 0;
    return Math.ceil(Math.max(bodyH, docH));
  }

  function reportNow() {
    var h = measureHeight();
    if (!isFinite(h) || h <= 0) return;
    if (lastHeight >= 0 && Math.abs(h - lastHeight) < ${RESIZE_DEADBAND_PX}) return;
    lastHeight = h;
    try {
      window.parent.postMessage({ type: "rin:live:resize", id: id, height: h }, "*");
    } catch (_e) {}
  }

  function report() {
    if (rafId) return;
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(function() {
        rafId = 0;
        reportNow();
      });
    } else {
      reportNow();
    }
  }

  applyTheme(currentTheme, null);

  window.rin = {
    get theme() { return currentTheme; },
    onThemeChange: function(fn) {
      if (typeof fn !== "function") return function() {};
      listeners.push(fn);
      return function() {
        var idx = listeners.indexOf(fn);
        if (idx !== -1) listeners.splice(idx, 1);
      };
    },
    resize: function() { report(); }
  };

  window.addEventListener("message", function(event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.type !== "rin:live:theme" || data.id !== id) return;
    applyTheme(data.theme, data.vars);
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](currentTheme); } catch (_e) {}
    }
    report();
  });

  function startObserving() {
    var target = document.getElementById("rin-live-root") || document.body;
    if (typeof ResizeObserver !== "undefined" && target) {
      new ResizeObserver(report).observe(target);
    }
    report();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObserving, { once: true });
  } else {
    startObserving();
  }
  window.addEventListener("load", report);
  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
    document.fonts.ready.then(report);
  }
})();`;

  const injectedHead = `<style data-rin-live-host>${baseCss}</style><script data-rin-live-host>${bridgeScript}</script>`;

  if (isFullDoc) {
    const headMatch = HEAD_OPEN_RE.exec(rawCode);
    if (headMatch) {
      const insertAt = headMatch.index + headMatch[0].length;
      return `${rawCode.slice(0, insertAt)}${injectedHead}${rawCode.slice(insertAt)}`;
    }
    const htmlMatch = HTML_OPEN_RE.exec(rawCode);
    if (htmlMatch) {
      const insertAt = htmlMatch.index + htmlMatch[0].length;
      return `${rawCode.slice(0, insertAt)}<head>${injectedHead}</head>${rawCode.slice(insertAt)}`;
    }
    return `${injectedHead}${rawCode}`;
  }

  const darkClass = opts.dark ? ' class="dark"' : "";
  return (
    `<!doctype html><html${darkClass} data-theme="${theme}" data-color-mode="${theme}">` +
    `<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>` +
    `${injectedHead}</head>` +
    `<body><div id="rin-live-root">${rawCode}</div></body></html>`
  );
}

function pruneDisconnectedEntries(): void {
  for (const [id, entry] of activeEntries) {
    if (entry.container.isConnected === false || entry.iframe.isConnected === false) {
      activeEntries.delete(id);
    }
  }
}

function handleHostMessage(event: MessageEvent): void {
  const data = event.data as { type?: unknown; id?: unknown; height?: unknown } | null;
  if (data?.type !== "rin:live:resize" || typeof data.id !== "string") return;

  pruneDisconnectedEntries();
  const entry = activeEntries.get(data.id);
  if (!entry) return;
  if (event.source !== entry.iframe.contentWindow) return;

  const clamped = clampHeight(Number(data.height));
  if (clamped === null) return;
  if (entry.lastHeight >= 0 && Math.abs(clamped - entry.lastHeight) < RESIZE_DEADBAND_PX) return;

  entry.lastHeight = clamped;
  entry.iframe.style.height = `${String(clamped)}px`;
  entry.stage.style.minHeight = "";
}

function broadcastTheme(): void {
  pruneDisconnectedEntries();
  if (activeEntries.size === 0) return;
  const snapshot = readHostTheme();
  for (const entry of activeEntries.values()) {
    try {
      entry.iframe.contentWindow?.postMessage(
        {
          type: "rin:live:theme",
          id: entry.id,
          theme: snapshot.theme,
          vars: snapshot.vars,
        },
        "*",
      );
    } catch {
      // Ignore detached or cross-realm transient postMessage errors
    }
  }
}

function ensureHostListeners(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (!messageListenerBound) {
    window.addEventListener("message", handleHostMessage);
    messageListenerBound = true;
  }
  if (!themeObserver && typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => {
      broadcastTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "data-color-mode", "style"],
    });
  }
}

function clearElementChildren(el: HTMLElement): void {
  if (typeof el.replaceChildren === "function") {
    el.replaceChildren();
    return;
  }
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

export async function enhanceLiveBlocks(targets: readonly HTMLElement[]): Promise<void> {
  if (targets.length === 0) return;
  ensureHostListeners();
  const snapshot = readHostTheme();

  for (const el of targets) {
    if (el.isConnected === false || el.dataset.rinLiveMounted === "1") continue;
    const encoded = el.dataset.rinLiveCode;
    if (!encoded) continue;

    let rawCode: string;
    try {
      rawCode = decodeLiveCode(encoded);
    } catch (err) {
      console.error("[prose-live] Failed to decode live block payload:", err);
      continue;
    }

    const stage = el.querySelector<HTMLElement>(".rin-live-stage") ?? el;
    liveCounter += 1;
    const id = `rin-live-${String(liveCounter)}`;
    const parsedInitial = el.dataset.rinLiveHeight
      ? clampHeight(Number.parseInt(el.dataset.rinLiveHeight, 10))
      : null;
    const initialHeight = parsedInitial ?? DEFAULT_LIVE_HEIGHT;

    const iframe = document.createElement("iframe");
    iframe.className = "rin-live-frame";
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("loading", "lazy");
    iframe.setAttribute("title", el.dataset.rinLiveTitle?.trim() || "Interactive demo");
    iframe.style.height = `${String(initialHeight)}px`;
    iframe.srcdoc = buildLiveSrcdoc(rawCode, {
      id,
      dark: snapshot.dark,
      vars: snapshot.vars,
    });

    clearElementChildren(stage);
    stage.appendChild(iframe);
    el.dataset.rinLiveMounted = "1";

    activeEntries.set(id, {
      id,
      container: el,
      stage,
      iframe,
      lastHeight: initialHeight,
    });
  }
}

export function resetLiveStateForTests(): void {
  activeEntries.clear();
  liveCounter = 0;
  if (messageListenerBound && typeof window !== "undefined") {
    window.removeEventListener("message", handleHostMessage);
    messageListenerBound = false;
  }
  themeObserver?.disconnect();
  themeObserver = null;
}
