interface CacheEntry<V> {
  readonly value: V;
  readonly expiresAt: number;
}

export class BoundedLruCache<V> {
  private readonly store = new Map<string, CacheEntry<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(maxEntries: number, ttlMs: number) {
    this.maxEntries = Math.max(1, maxEntries);
    this.ttlMs = Math.max(1, ttlMs);
  }

  has(key: string): boolean {
    const entry = this.store.get(key);
    if (!entry) return false;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return false;
    }
    return true;
  }

  get(key: string): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh insertion order for LRU eviction.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    this.store.delete(key);
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

const textDecoder = new TextDecoder();

export async function readResponseTextLimited(
  res: Response,
  maxBytes: number,
): Promise<string | null> {
  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength <= maxBytes ? textDecoder.decode(buf) : null;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } catch {
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return textDecoder.decode(merged);
}

export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (err instanceof Error && err.name === "AbortError");
}

export async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Iconify request timed out", "TimeoutError"));
  }, timeoutMs);
  const onOuterAbort = () => {
    controller.abort(outerSignal?.reason);
  };
  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timer);
      throw outerSignal.reason ?? new DOMException("Aborted", "AbortError");
    }
    outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }
  try {
    return await fetch(url, { signal: controller.signal });
  } catch (err) {
    if (timedOut && !outerSignal?.aborted) {
      throw new DOMException("Iconify request timed out", "TimeoutError");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

export async function fetchIconifyHostWithFallback(
  hosts: readonly string[],
  startIndex: number,
  pathAndQuery: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ response: Response; hostIndex: number }> {
  let lastResponse: Response | null = null;
  let lastError: unknown = null;
  const total = hosts.length;

  for (let offset = 0; offset < total; offset += 1) {
    const index = (startIndex + offset) % total;
    const host = hosts[index]!;
    try {
      const res = await fetchWithTimeout(`${host}${pathAndQuery}`, timeoutMs, signal);
      if (res.status === 429 || res.status >= 500) {
        await lastResponse?.body?.cancel().catch(() => {});
        lastResponse = res;
        continue;
      }
      await lastResponse?.body?.cancel().catch(() => {});
      return { response: res, hostIndex: index };
    } catch (err) {
      if (isAbortError(err, signal)) {
        await lastResponse?.body?.cancel().catch(() => {});
        throw err;
      }
      lastError = err;
    }
  }

  if (lastResponse) return { response: lastResponse, hostIndex: startIndex };
  throw lastError ?? new Error("Iconify request failed");
}
