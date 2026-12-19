import { describe, expect, test } from "bun:test";
import { appendImageUploadMetadata } from "../lib/avatar-upload.ts";

describe("appendImageUploadMetadata BlurHash encoding", () => {
  test("appends blurhash when encoding succeeds", async () => {
    const form = new FormData();
    const file = new File([new Uint8Array([1, 2, 3])], "avatar.webp", { type: "image/webp" });

    await appendImageUploadMetadata(form, file, {
      compress: async () => null,
      encodeBlurHash: async () => ({
        hash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
        width: 512,
        height: 512,
      }),
    });

    expect(form.get("blurhash")).toBe("LEHV6nWB2yk8pyo0adR*.7kCMdnj");
  });

  test("succeeds silently without blurhash when encoding fails", async () => {
    const form = new FormData();
    const file = new File([new Uint8Array([1, 2, 3])], "cover.webp", { type: "image/webp" });

    await appendImageUploadMetadata(form, file, {
      compress: async () => null,
      encodeBlurHash: async () => {
        throw new Error("canvas unavailable");
      },
    });

    expect(form.get("blurhash")).toBeNull();
  });
});
