import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  extractImagesFromMarkdown,
  extractPlainText,
  RENDER_VERSION,
  slugifyHeading,
} from "../text.ts";

describe("@openrin/markdown/text", () => {
  test("exports lightweight text helpers and RENDER_VERSION without importing marked", () => {
    expect(extractPlainText("<p>Hello <b>world</b> &amp; friends</p><pre>code()</pre>")).toBe(
      "Hello world & friends",
    );
    expect(
      extractImagesFromMarkdown('![a](/img/1.png) <img src="https://example.com/2.jpg">'),
    ).toEqual(["/img/1.png", "https://example.com/2.jpg"]);
    expect(slugifyHeading("Hello, World!")).toBe("hello-world");
    expect(RENDER_VERSION).toBe(5);

    const textSrc = readFileSync(resolve(import.meta.dir, "../text.ts"), "utf8");
    const blocksSrc = readFileSync(resolve(import.meta.dir, "../render/blocks.ts"), "utf8");
    const typesSrc = readFileSync(resolve(import.meta.dir, "../types.ts"), "utf8");
    expect(textSrc).not.toContain('"marked"');
    expect(blocksSrc).not.toContain('"marked"');
    expect(typesSrc).not.toContain('"marked"');
  });
});
