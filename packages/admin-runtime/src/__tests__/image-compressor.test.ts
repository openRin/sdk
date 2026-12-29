import { afterEach, describe, expect, test } from "bun:test";
import { compressUrlToVariants } from "../lib/image-compressor.ts";

const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
});

describe("compressUrlToVariants URL validation", () => {
  test("rejects backslash, protocol-relative, non-http(s), and control-char URLs before fetching", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    }) as unknown as typeof fetch;

    for (const bad of [
      "",
      "   ",
      "/\\evil.com/a.png",
      "//evil.com/a.png",
      "/blob/a\\b.png",
      "/blob/a\x00.png",
      "/blob/a\r\nb.png",
      "/blob/a\x1fb.png",
      "/blob/a\x7fb.png",
      "https://evil.com/a\\b.png",
      "javascript:alert(1)",
    ]) {
      await expect(compressUrlToVariants(bad)).rejects.toThrow("INVALID_URL");
    }
    expect(fetchCalls).toBe(0);
  });

  test("fetches safe root-relative paths with same-origin credentials and https URLs with cors", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    }) as unknown as typeof fetch;

    // In Bun test env without document, compressBlobToVariants returns null cleanly
    await compressUrlToVariants("/blob/uploads/photo.png");
    await compressUrlToVariants("https://cdn.example.com/photo.png");

    expect(seen).toEqual([
      { url: "/blob/uploads/photo.png", init: { credentials: "same-origin" } },
      { url: "https://cdn.example.com/photo.png", init: { mode: "cors" } },
    ]);
  });
});
