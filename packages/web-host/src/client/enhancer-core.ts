import { runWhenVisible } from "../lib/visit-beacon.ts";

function applyBeaconTemplate(
  el: HTMLElement,
  template: string,
  data: Record<string, unknown>,
): void {
  let out = template;
  let replaced = false;
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === "number" || typeof value === "string") {
      const token = `__${key.toUpperCase()}__`;
      if (out.includes(token)) {
        out = out.replaceAll(token, String(value));
        replaced = true;
      }
    }
  }
  if (replaced) {
    el.textContent = out;
  }
}

function getDocumentReferer(): string | undefined {
  if (typeof document === "undefined" || typeof document.referrer !== "string") {
    return undefined;
  }
  const ref = document.referrer.trim();
  return ref ? ref.slice(0, 512) : undefined;
}

export function buildBeaconPayload(
  pathname: string,
  rawPayload: string | undefined,
  referer = getDocumentReferer(),
): Record<string, unknown> | null {
  let body: Record<string, unknown> = { path: pathname };
  if (rawPayload) {
    try {
      const parsed = JSON.parse(rawPayload) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = { path: pathname, ...parsed };
      }
    } catch {
      return null;
    }
  }
  if (referer && body.referer === undefined) {
    body.referer = referer;
  }
  return body;
}

async function sendElementBeacon(el: HTMLElement): Promise<void> {
  const url = el.dataset.rinBeaconUrl?.trim();
  if (!url) return;
  const template = el.dataset.rinBeaconTemplate;
  const body = buildBeaconPayload(window.location.pathname, el.dataset.rinBeaconPayload);
  if (!body) return;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    });
    if (!res.ok || !template) return;
    const data = (await res.json()) as Record<string, unknown>;
    if (data && typeof data === "object") {
      applyBeaconTemplate(el, template, data);
    }
  } catch {
    // Keep server-rendered content if beacon endpoint is unavailable.
  }
}

async function sendMetaBeacon(): Promise<void> {
  const urlMeta = document.querySelector<HTMLMetaElement>('meta[name="rin-beacon-url"]');
  const url = urlMeta?.content?.trim();
  if (!url) return;
  const payloadMeta = document.querySelector<HTMLMetaElement>('meta[name="rin-beacon-payload"]');
  const body = buildBeaconPayload(window.location.pathname, payloadMeta?.content);
  if (!body) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    });
  } catch {
    // Ignore beacon errors when offline or endpoint is unavailable.
  }
}

export function installImageFallbacks(): void {
  for (const img of document.querySelectorAll<HTMLImageElement>("img[data-rin-original-src]")) {
    if (img.dataset.rinFallbackBound === "1") continue;
    img.dataset.rinFallbackBound = "1";
    const fallbackToOriginal = () => {
      const orig = img.dataset.rinOriginalSrc;
      if (!orig || img.dataset.rinFellBack === "1") return;
      img.dataset.rinFellBack = "1";
      img.removeAttribute("srcset");
      img.removeAttribute("sizes");
      img.src = orig;
    };
    img.addEventListener("error", fallbackToOriginal);
    if (img.complete && img.naturalWidth === 0) {
      fallbackToOriginal();
    }
  }
}

let beaconScheduled = false;

export function enhanceCore(): void {
  installImageFallbacks();
  if (beaconScheduled) return;
  beaconScheduled = true;
  runWhenVisible(document, () => {
    const beaconEls = document.querySelectorAll<HTMLElement>("[data-rin-beacon-url]");
    for (const el of beaconEls) {
      void sendElementBeacon(el);
    }
    if (beaconEls.length === 0) {
      void sendMetaBeacon();
    }
  });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", enhanceCore);
  } else {
    enhanceCore();
  }
}
