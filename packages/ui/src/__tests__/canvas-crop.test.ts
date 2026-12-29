import { describe, expect, test } from "bun:test";
import {
  clampCropOffsets,
  DEFAULT_CROP_QUALITY,
  exportCroppedImageBlob,
  fetchImageFileFromUrl,
  getCropBaseScale,
  isSafeRelativeUrl,
  normalizeCropQuality,
  normalizeRadiusRatio,
  resolveCropVariantSpecs,
  traceRoundedRectPath,
} from "../utils/canvas-crop.ts";

describe("canvas-crop helpers", () => {
  test("normalizeRadiusRatio clamps invalid, negative, and oversized ratios", () => {
    expect(normalizeRadiusRatio(undefined)).toBe(0);
    expect(normalizeRadiusRatio(-0.2)).toBe(0);
    expect(normalizeRadiusRatio(Number.NaN)).toBe(0);
    expect(normalizeRadiusRatio(0.22)).toBe(0.22);
    expect(normalizeRadiusRatio(0.8)).toBe(0.5);
  });

  test("traceRoundedRectPath clamps radius to half the shortest edge and emits closed path", () => {
    const ops: Array<{ op: string; args: number[] }> = [];
    const mockCtx = {
      moveTo: (x: number, y: number) => ops.push({ op: "moveTo", args: [x, y] }),
      arcTo: (x1: number, y1: number, x2: number, y2: number, r: number) =>
        ops.push({ op: "arcTo", args: [x1, y1, x2, y2, r] }),
      closePath: () => ops.push({ op: "closePath", args: [] }),
    };

    traceRoundedRectPath(mockCtx, 4, 4, 100, 80, 16);
    expect(ops[0]).toEqual({ op: "moveTo", args: [20, 4] });
    expect(ops[1]).toEqual({ op: "arcTo", args: [104, 4, 104, 84, 16] });
    expect(ops[4]).toEqual({ op: "arcTo", args: [4, 4, 104, 4, 16] });
    expect(ops[5]).toEqual({ op: "closePath", args: [] });

    ops.length = 0;
    traceRoundedRectPath(mockCtx, 0, 0, 100, 60, 999);
    expect(ops[0]).toEqual({ op: "moveTo", args: [30, 0] });
    expect(ops[1]).toEqual({ op: "arcTo", args: [100, 0, 100, 60, 30] });

    ops.length = 0;
    traceRoundedRectPath(mockCtx, 0, 0, 100, 100, 0);
    expect(ops[0]).toEqual({ op: "moveTo", args: [0, 0] });
    expect(ops[1]).toEqual({ op: "arcTo", args: [100, 0, 100, 100, 0] });
  });

  test("getCropBaseScale and clampCropOffsets keep image covering the stage", () => {
    // 1000x500 landscape image inside 280x280 square stage -> scale = 280/500 = 0.56
    expect(getCropBaseScale(1000, 500, 280, 280)).toBeCloseTo(0.56, 4);
    expect(clampCropOffsets(1000, 500, 280, 280, 1, 999, 999)).toEqual({ x: 140, y: 0 });
    expect(clampCropOffsets(1000, 500, 280, 280, 1, -999, -999)).toEqual({ x: -140, y: 0 });

    // 600x900 portrait image inside 320x180 wide stage -> scale = 320/600
    const scale = getCropBaseScale(600, 900, 320, 180);
    expect(scale).toBeCloseTo(320 / 600, 4);
    expect(clampCropOffsets(600, 900, 320, 180, 1, 50, -500)).toEqual({ x: 0, y: -150 });
    // At zoom 2, horizontal pan is unlocked
    const zoomed = clampCropOffsets(600, 900, 320, 180, 2, 500, 0);
    expect(zoomed.x).toBe(160);
    expect(zoomed.y).toBe(0);
  });

  test("normalizeCropQuality defaults to 0.85 and clamps to [0.1, 1]", () => {
    expect(normalizeCropQuality(undefined)).toBe(DEFAULT_CROP_QUALITY);
    expect(DEFAULT_CROP_QUALITY).toBe(0.85);
    expect(normalizeCropQuality(Number.NaN)).toBe(0.85);
    expect(normalizeCropQuality(0.01)).toBe(0.1);
    expect(normalizeCropQuality(0.82)).toBe(0.82);
    expect(normalizeCropQuality(1.5)).toBe(1);
  });

  test("resolveCropVariantSpecs computes dimensions and flags matching primary upload for reuse", () => {
    const resolved = resolveCropVariantSpecs(
      [
        { key: "sm", width: 32, format: "webp", quality: 0.82 },
        { key: "md", width: 64, format: "webp", quality: 0.82 },
        { key: "apple", width: 180, format: "webp", quality: 0.84 },
        { key: "pngSame", width: 180, format: "png" },
        { key: " ", width: 32 },
        { key: "bad", width: 0 },
      ],
      { outputWidth: 180, outputHeight: 180, outputFormat: "webp" },
    );

    expect(resolved).toEqual([
      { key: "sm", width: 32, height: 32, format: "webp", quality: 0.82, reusesPrimary: false },
      { key: "md", width: 64, height: 64, format: "webp", quality: 0.82, reusesPrimary: false },
      { key: "apple", width: 180, height: 180, format: "webp", quality: 0.84, reusesPrimary: true },
      {
        key: "pngSame",
        width: 180,
        height: 180,
        format: "png",
        quality: 0.85,
        reusesPrimary: false,
      },
    ]);
  });

  test("exportCroppedImageBlob forwards default and custom webp quality to canvas.toBlob", async () => {
    const calls: Array<{ type?: string; quality?: number }> = [];
    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    g.document = {
      createElement() {
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            clearRect() {},
            save() {},
            restore() {},
            beginPath() {},
            clip() {},
            drawImage() {},
            imageSmoothingEnabled: false,
            imageSmoothingQuality: "low",
          }),
          toBlob(cb: (b: Blob | null) => void, type?: string, quality?: number) {
            calls.push({ type, quality });
            cb(new Blob(["ok"], { type: type ?? "image/webp" }));
          },
        };
      },
    };
    try {
      const fakeImg = { naturalWidth: 400, naturalHeight: 400 } as HTMLImageElement;
      await exportCroppedImageBlob(fakeImg, {
        stageWidth: 280,
        stageHeight: 280,
        outputWidth: 180,
        outputHeight: 180,
        zoom: 1,
        offsetX: 0,
        offsetY: 0,
        outputFormat: "webp",
      });
      await exportCroppedImageBlob(fakeImg, {
        stageWidth: 280,
        stageHeight: 280,
        outputWidth: 32,
        outputHeight: 32,
        zoom: 1,
        offsetX: 0,
        offsetY: 0,
        outputFormat: "webp",
        quality: 0.82,
      });
      expect(calls).toEqual([
        { type: "image/webp", quality: 0.85 },
        { type: "image/webp", quality: 0.82 },
      ]);
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
    }
  });

  test("isSafeRelativeUrl and fetchImageFileFromUrl reject backslash, protocol-relative, and control characters", async () => {
    expect(isSafeRelativeUrl("/blob/avatar.png")).toBe(true);
    expect(isSafeRelativeUrl("/api/media/1?w=128")).toBe(true);

    const badRelativeUrls = [
      "//evil.com/a.png",
      "/\\evil.com/a.png",
      "/blob/a\\b.png",
      "/blob/a\x00.png",
      "/blob/a\nb.png",
      "/blob/a\rb.png",
      "/blob/a\x1fb.png",
      "/blob/a\x7fb.png",
      "https://example.com/a.png",
    ];
    for (const bad of badRelativeUrls) {
      expect(isSafeRelativeUrl(bad)).toBe(false);
    }

    const origFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    }) as unknown as typeof fetch;
    try {
      for (const bad of [
        "/\\evil.com/a.png",
        "//evil.com/a.png",
        "/blob/a\x00.png",
        "/blob/a\r\nb.png",
        "/blob/a\x7fb.png",
        "https://evil.com/a\\b.png",
      ]) {
        await expect(fetchImageFileFromUrl(bad, 1024)).rejects.toThrow("INVALID_URL");
      }
      expect(fetchCalled).toBe(false);

      const file = await fetchImageFileFromUrl("/blob/avatar.png", 1024);
      expect(fetchCalled).toBe(true);
      expect(file.type).toBe("image/png");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
