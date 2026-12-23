import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

interface LessRenderer {
  render(
    input: string,
    options?: { filename?: string; paths?: string[] },
  ): Promise<{ css: string }>;
}

const require = createRequire(import.meta.url);
const less = require("less") as LessRenderer;

describe("footnote scroll-margin styles", () => {
  test("applies --header-scroll-offset to .rin-footnote-ref anchor targets (#fnref-*)", async () => {
    const proseLessPath = resolve(import.meta.dir, "../styles/prose.less");
    const source = readFileSync(proseLessPath, "utf8");
    const { css } = await less.render(source, {
      filename: proseLessPath,
      paths: [dirname(proseLessPath)],
    });

    const refLinkRule = /\.rin-prose\s+\.rin-footnote-ref\s+a\s*\{([^}]*)\}/.exec(css);
    expect(refLinkRule).not.toBeNull();
    expect(refLinkRule![1]).toContain("scroll-margin-top: var(--header-scroll-offset, 5.5rem)");

    const footnoteItemRule = /\.rin-prose\s+\.rin-footnotes\s+li\[id\^="fn-"\]\s*\{([^}]*)\}/.exec(
      css,
    );
    expect(footnoteItemRule).not.toBeNull();
    expect(footnoteItemRule![1]).toContain(
      "scroll-margin-top: var(--header-scroll-offset, 5.5rem)",
    );
  });
});
