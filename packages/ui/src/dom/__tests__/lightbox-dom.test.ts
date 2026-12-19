import { describe, expect, test } from "bun:test";
import { collectLightboxGallery } from "../lightbox-dom.ts";

function makeImg(src: string, parent?: Record<string, unknown>) {
  return {
    src,
    currentSrc: src,
    alt: "",
    dataset: {},
    naturalWidth: 100,
    naturalHeight: 100,
    getBoundingClientRect: () => ({ width: 100, height: 100 }),
    closest(selector: string) {
      expect(selector).not.toContain("classic-moment-item");
      expect(selector).not.toContain("shiue-moment-item");
      expect(selector).toContain("[data-rin-lightbox-group]");
      expect(selector).toContain(".rin-prose");
      return parent ?? null;
    },
  } as unknown as HTMLImageElement;
}

describe("collectLightboxGallery", () => {
  test("queries only generic [data-rin-lightbox-group] and .rin-prose containers", () => {
    const img1 = makeImg("https://img.example/1.webp");
    const img2 = makeImg("https://img.example/2.webp");
    const group = {
      querySelectorAll: () => [img1, img2],
    };
    const trigger = makeImg("https://img.example/2.webp", group);
    // Replace second entry to match identity for index lookup
    group.querySelectorAll = () => [img1, trigger];

    const gallery = collectLightboxGallery(trigger);
    expect(gallery.items).toHaveLength(2);
    expect(gallery.index).toBe(1);
  });
});
