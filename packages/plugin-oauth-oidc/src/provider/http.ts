export const DEFAULT_MAX_JSON_BYTES = 64 * 1024;
export const DEFAULT_MAX_REDIRECTS = 3;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface SafeRedirectFetchOptions {
  fetchImpl?: typeof fetch;
  maxRedirects?: number;
  validateUrl: (url: string) => string;
}

export interface SafeRedirectFetchResult {
  res: Response;
  finalUrl: string;
}

export async function cancelResponseBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // Best-effort connection cleanup
  }
}

export async function fetchWithSafeRedirects(
  initialUrl: string,
  init: RequestInit,
  options: SafeRedirectFetchOptions,
): Promise<SafeRedirectFetchResult> {
  const fetchFn = options.fetchImpl;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  let currentUrl = options.validateUrl(initialUrl);
  let currentInit: RequestInit = { ...init, redirect: "manual" };

  for (let hop = 0; ; hop++) {
    const res = await (fetchFn && fetchFn !== globalThis.fetch
      ? fetchFn(currentUrl, currentInit)
      : fetch(currentUrl, currentInit));
    if (!REDIRECT_STATUSES.has(res.status)) {
      return { res, finalUrl: currentUrl };
    }

    const location = res.headers.get("location")?.trim();
    await cancelResponseBody(res);

    if (!location) {
      throw new Error(`Redirect (${res.status}) missing Location header for ${currentUrl}`);
    }
    if (hop >= maxRedirects) {
      throw new Error(`Too many redirects (>${maxRedirects}) while fetching ${initialUrl}`);
    }

    let resolved: string;
    try {
      resolved = new URL(location, currentUrl).toString();
    } catch {
      throw new Error(`Invalid redirect URL "${location}" from ${currentUrl}`);
    }

    currentUrl = options.validateUrl(resolved);
    if (res.status === 303 && currentInit.method && currentInit.method !== "GET") {
      currentInit = { ...currentInit, method: "GET", body: undefined };
    }
  }
}

export async function readBoundedJson(
  res: Response,
  maxBytes = DEFAULT_MAX_JSON_BYTES,
  label = "Response",
): Promise<unknown> {
  const contentLengthHeader = res.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await cancelResponseBody(res);
      throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes`);
    }
  }

  let bytes: Uint8Array;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes`);
    }
    bytes = new Uint8Array(buffer);
  }

  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as unknown;
}
