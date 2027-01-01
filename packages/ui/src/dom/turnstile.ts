import { RotateCw } from "lucide";
import { el, lucideSvg } from "./dom-helpers.ts";

export type TurnstileWidgetState = "loading" | "rendered" | "ready" | "error";

export interface TurnstileWidgetOptions {
  retryLabel?: string;
  onRender?: () => void;
  onStateChange?: (state: TurnstileWidgetState) => void;
}

export interface TurnstileWidgetHandle {
  readonly element: HTMLDivElement;
  reset: () => void;
  destroy: () => void;
  ensureRendered: () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
  ready?: (callback: () => void) => void;
}

const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TURNSTILE_SCRIPT_PREFIX = "https://challenges.cloudflare.com/turnstile/v0/api.js";
const TURNSTILE_LOAD_TIMEOUT_MS = 12_000;

let turnstileScriptPromise: Promise<TurnstileApi | null> | null = null;

function getWindowTurnstile(): TurnstileApi | null {
  const win = window as unknown as { turnstile?: TurnstileApi };
  return win.turnstile && typeof win.turnstile.render === "function" ? win.turnstile : null;
}

function whenTurnstileReady(api: TurnstileApi): Promise<TurnstileApi | null> {
  if (typeof api.ready !== "function") return Promise.resolve(api);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: TurnstileApi | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      finish(getWindowTurnstile() ?? api);
    }, TURNSTILE_LOAD_TIMEOUT_MS);
    try {
      api.ready?.(() => finish(getWindowTurnstile() ?? api));
    } catch {
      // Fall back to direct API when turnstile.ready throws in constrained environments.
      finish(api);
    }
  });
}

function findExistingTurnstileScript(): HTMLScriptElement | null {
  for (const script of document.querySelectorAll<HTMLScriptElement>("script[src]")) {
    if (script.src.startsWith(TURNSTILE_SCRIPT_PREFIX)) return script;
  }
  return null;
}

function loadTurnstileApi(): Promise<TurnstileApi | null> {
  const existingApi = getWindowTurnstile();
  if (existingApi) return whenTurnstileReady(existingApi);
  if (turnstileScriptPromise) return turnstileScriptPromise;

  const promise = new Promise<TurnstileApi | null>((resolve) => {
    let settled = false;
    let script = findExistingTurnstileScript();
    if (script && script.dataset.rinTurnstileState !== "loading") {
      // Existing script settled earlier without exposing window.turnstile; replace it cleanly.
      script.remove();
      script = null;
    }

    const injected = !script;
    if (!script) {
      script = document.createElement("script");
      script.src = TURNSTILE_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.dataset.rinTurnstileState = "loading";
    }

    const cleanup = () => {
      clearTimeout(timer);
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onError);
    };

    const fail = () => {
      if (settled) return;
      settled = true;
      cleanup();
      script.remove();
      if (turnstileScriptPromise === promise) turnstileScriptPromise = null;
      resolve(null);
    };

    const onLoad = () => {
      if (settled) return;
      const loaded = getWindowTurnstile();
      if (!loaded) {
        fail();
        return;
      }
      settled = true;
      cleanup();
      delete script.dataset.rinTurnstileState;
      void whenTurnstileReady(loaded).then((readyApi) => {
        if (turnstileScriptPromise === promise) turnstileScriptPromise = null;
        resolve(readyApi);
      });
    };

    const onError = () => {
      fail();
    };

    const timer = setTimeout(fail, TURNSTILE_LOAD_TIMEOUT_MS);
    script.addEventListener("load", onLoad);
    script.addEventListener("error", onError);
    if (injected) document.head.append(script);
  });

  turnstileScriptPromise = promise;
  return promise;
}

function isContainerVisible(node: HTMLElement): boolean {
  if (!node.isConnected) return false;
  let cur: HTMLElement | null = node;
  while (cur) {
    if (cur.hidden || cur.hasAttribute?.("hidden")) return false;
    if (cur.style?.display === "none" || cur.style?.visibility === "hidden") return false;
    if (typeof getComputedStyle === "function") {
      try {
        const style = getComputedStyle(cur);
        if (style.display === "none" || style.visibility === "hidden") return false;
      } catch {
        // Ignore non-DOM mock elements that do not support getComputedStyle.
      }
    }
    cur = cur.parentElement;
  }
  return true;
}

export function createTurnstileWidget(
  siteKey: string,
  onToken: (token: string) => void,
  options?: TurnstileWidgetOptions,
): TurnstileWidgetHandle {
  const container = el("div", { class: "rin-turnstile", dataset: { state: "loading" } });
  let state: TurnstileWidgetState = "loading";
  let widgetId: string | null = null;
  let destroyed = false;
  let loading = false;
  let attemptId = 0;
  let loadedApi: TurnstileApi | null = null;
  let visibilityObserver: MutationObserver | null = null;

  const setState = (next: TurnstileWidgetState) => {
    state = next;
    container.dataset.state = next;
    options?.onStateChange?.(next);
  };

  const stopVisibilityObserver = () => {
    visibilityObserver?.disconnect();
    visibilityObserver = null;
  };

  const showLoadingPlaceholder = () => {
    if (widgetId) return;
    setState("loading");
    container.replaceChildren(
      el("span", { class: "rin-turnstile-spinner", "aria-hidden": "true" }),
    );
  };

  const showRetryControl = () => {
    if (widgetId) return;
    setState("error");
    const retryLabel = options?.retryLabel?.trim() || "Retry";
    const retryChildren = options?.retryLabel?.trim()
      ? [lucideSvg(RotateCw, 14), el("span", null, retryLabel)]
      : [lucideSvg(RotateCw, 14)];
    const retryBtn = el(
      "button",
      {
        type: "button",
        class: "rin-turnstile-retry",
        "aria-label": retryLabel,
        title: retryLabel,
        onClick: (event: Event) => {
          event.preventDefault();
          startMount();
        },
      },
      ...retryChildren,
    );
    container.replaceChildren(retryBtn);
  };

  const ensureVisibilityObserver = () => {
    if (visibilityObserver || destroyed || typeof MutationObserver === "undefined") return;
    const root = document.documentElement ?? document.body;
    if (!root) return;
    visibilityObserver = new MutationObserver(() => {
      if (destroyed || widgetId || !loadedApi) {
        stopVisibilityObserver();
        return;
      }
      if (isContainerVisible(container)) {
        tryRender();
      }
    });
    visibilityObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "style", "class"],
    });
  };

  const tryRender = () => {
    if (destroyed || widgetId || !loadedApi) return;
    if (!isContainerVisible(container)) {
      ensureVisibilityObserver();
      return;
    }
    stopVisibilityObserver();
    container.replaceChildren();
    try {
      let callbackSettled = false;
      const renderedId = loadedApi.render(container, {
        sitekey: siteKey,
        callback: (token: string) => {
          if (destroyed) return;
          callbackSettled = true;
          setState("ready");
          onToken(token);
        },
        "expired-callback": () => {
          if (destroyed) return;
          callbackSettled = true;
          setState("rendered");
          onToken("");
        },
        "error-callback": () => {
          if (destroyed) return;
          callbackSettled = true;
          setState("error");
          onToken("");
        },
      });
      if (!renderedId) {
        showRetryControl();
        return;
      }
      widgetId = renderedId;
      if (!callbackSettled) setState("rendered");
      options?.onRender?.();
    } catch {
      widgetId = null;
      showRetryControl();
    }
  };

  const startMount = () => {
    if (destroyed || widgetId) return;
    const currentAttempt = ++attemptId;
    loading = true;
    loadedApi = null;
    showLoadingPlaceholder();

    void loadTurnstileApi().then((api) => {
      if (destroyed || currentAttempt !== attemptId) return;
      loading = false;
      if (!api) {
        showRetryControl();
        return;
      }
      loadedApi = api;
      tryRender();
    });
  };

  startMount();

  return {
    element: container,
    ensureRendered() {
      if (destroyed) return;
      if (widgetId) {
        if (state === "error") {
          const api = getWindowTurnstile() ?? loadedApi;
          if (api) {
            try {
              api.reset(widgetId);
              setState("rendered");
              return;
            } catch {
              // Fall back to clean re-mount if Turnstile lost the widget instance.
              widgetId = null;
            }
          }
        }
        return;
      }
      if (loadedApi && isContainerVisible(container)) {
        tryRender();
        return;
      }
      if (state === "error" || !loading) {
        startMount();
      }
    },
    reset() {
      onToken("");
      if (destroyed) return;
      const api = getWindowTurnstile() ?? loadedApi;
      if (widgetId && api) {
        try {
          api.reset(widgetId);
          setState("rendered");
          return;
        } catch {
          // Fall back to re-mounting when widget reset throws.
          widgetId = null;
        }
      }
      startMount();
    },
    destroy() {
      destroyed = true;
      attemptId += 1;
      stopVisibilityObserver();
      const api = getWindowTurnstile() ?? loadedApi;
      if (widgetId && api) {
        try {
          api.remove(widgetId);
        } catch {
          // Best-effort cleanup if Turnstile script unloaded.
        }
        widgetId = null;
      }
      container.replaceChildren();
    },
  };
}
