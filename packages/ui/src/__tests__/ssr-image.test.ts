import { describe, expect, test } from "bun:test";
import { renderNode } from "@openrin/jsx/jsx-runtime";
import { RinImage } from "../ssr/primitives.tsx";

describe("RinImage SSR BlurHash attributes", () => {
  test("omits blurhash attributes when unset", () => {
    const html = renderNode(RinImage({ src: "/blob/a.webp", alt: "a" }));
    expect(html).not.toContain("data-rin-blurhash");
    expect(html).not.toContain("data-rin-blurhash-mode");
  });

  test('emits data-rin-blurhash and data-rin-blurhash-mode="cover"', () => {
    const hash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
    const coverHtml = renderNode(
      RinImage({
        src: "/blob/cover.webp",
        alt: "cover",
        blurhash: hash,
        blurhashMode: "cover",
      }),
    );
    expect(coverHtml).toContain(`data-rin-blurhash="${hash}"`);
    expect(coverHtml).toContain('data-rin-blurhash-mode="cover"');

    const inlineHtml = renderNode(
      RinImage({
        src: "/blob/inline.webp",
        alt: "inline",
        blurhash: ` ${hash} `,
        blurhashMode: "inline",
      }),
    );
    expect(inlineHtml).toContain(`data-rin-blurhash="${hash}"`);
    expect(inlineHtml).not.toContain("data-rin-blurhash-mode");
  });
});
