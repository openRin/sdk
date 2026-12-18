import { describe, expect, test } from "bun:test";
import {
  appendBlurHashFragment,
  decodeBlurHash,
  encodeBlurHash,
  encodeImageFileBlurHash,
  isValidBlurHash,
  parseBlurHashFragment,
} from "../dom.ts";

describe("BlurHash codec and URL fragment helpers", () => {
  test("round-trips uniform and gradient RGBA buffers with accurate color fidelity", () => {
    const w = 16;
    const h = 12;
    const solid = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      solid[i * 4] = 48;
      solid[i * 4 + 1] = 128;
      solid[i * 4 + 2] = 220;
      solid[i * 4 + 3] = 255;
    }

    const hash = encodeBlurHash(solid, w, h, 4, 3);
    expect(isValidBlurHash(hash)).toBe(true);
    expect(hash.length).toBe(4 + 2 * 4 * 3);

    const decoded = decodeBlurHash(hash, w, h);
    expect(decoded.length).toBe(w * h * 4);
    // Spot check center pixel matches uniform color closely
    const center = ((h >> 1) * w + (w >> 1)) * 4;
    expect(Math.abs(decoded[center]! - 48)).toBeLessThanOrEqual(4);
    expect(Math.abs(decoded[center + 1]! - 128)).toBeLessThanOrEqual(4);
    expect(Math.abs(decoded[center + 2]! - 220)).toBeLessThanOrEqual(4);
    expect(decoded[center + 3]).toBe(255);

    // Gradient image round-trip (red left -> blue right)
    const grad = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const t = x / (w - 1);
        const idx = (y * w + x) * 4;
        grad[idx] = Math.round(255 * (1 - t));
        grad[idx + 1] = 32;
        grad[idx + 2] = Math.round(255 * t);
        grad[idx + 3] = 255;
      }
    }
    const gradHash = encodeBlurHash(grad, w, h, 4, 3);
    const gradDecoded = decodeBlurHash(gradHash, 8, 6);
    expect(gradDecoded.length).toBe(8 * 6 * 4);
    // Left edge should be redder than right edge; right edge bluer than left edge
    expect(gradDecoded[0]!).toBeGreaterThan(gradDecoded[(8 - 1) * 4]!);
    expect(gradDecoded[(8 - 1) * 4 + 2]!).toBeGreaterThan(gradDecoded[2]!);
  });

  test("decodes official Wolt BlurHash reference vector and rejects invalid hashes", () => {
    const refHash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
    expect(isValidBlurHash(refHash)).toBe(true);
    const pixels = decodeBlurHash(refHash, 32, 24);
    expect(pixels.length).toBe(32 * 24 * 4);
    expect(pixels[3]).toBe(255);

    expect(isValidBlurHash("")).toBe(false);
    expect(isValidBlurHash("short")).toBe(false);
    expect(isValidBlurHash("LEHV6nWB2yk8pyo0adR*.7kCMdn")).toBe(false);
    expect(() => decodeBlurHash("invalid", 8, 8)).toThrow();
  });

  test("parseBlurHashFragment and appendBlurHashFragment preserve special Base83 chars", () => {
    // Construct a valid 1x1 BlurHash containing special URL characters (#, ?, %, +, =)
    // 1x1 sizeFlag = 0 -> '0', maxVal = 0 -> '0', DC = 4 base83 chars: '#?+='
    const specialHash = "00#?+=";
    expect(isValidBlurHash(specialHash)).toBe(true);

    const tagged = appendBlurHashFragment("https://cdn.example/photo.webp?v=1", {
      hash: specialHash,
      width: 1200,
      height: 800,
    });
    expect(tagged).toContain("https://cdn.example/photo.webp?v=1#blurhash=");
    expect(tagged).toContain("%23");
    expect(tagged).toContain("%3F");
    expect(tagged).toContain("%2B");
    expect(tagged).toContain("&width=1200&height=800");

    expect(parseBlurHashFragment(tagged)).toEqual({
      hash: specialHash,
      width: 1200,
      height: 800,
    });

    // Unencoded literal '+' and '=' inside fragment are preserved (not turned into space!)
    expect(
      parseBlurHashFragment(`/blob/a.jpg#blurhash=${specialHash}&width=640&height=480`),
    ).toEqual({
      hash: specialHash,
      width: 640,
      height: 480,
    });

    // Replacing existing fragment
    const replaced = appendBlurHashFragment(tagged, {
      hash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
      width: 800,
      height: 600,
    });
    expect(parseBlurHashFragment(replaced)).toEqual({
      hash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
      width: 800,
      height: 600,
    });

    expect(parseBlurHashFragment("/blob/plain.png")).toBeNull();
    expect(parseBlurHashFragment("/blob/bad.png#blurhash=123")).toBeNull();
  });

  test("encodeImageFileBlurHash returns null safely in non-browser or for SVG blobs", async () => {
    const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], {
      type: "image/svg+xml",
    });
    expect(await encodeImageFileBlurHash(svg)).toBeNull();
    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    expect(await encodeImageFileBlurHash(png)).toBeNull();
  });
});
