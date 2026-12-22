import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("prose code block styles aligned with Shiki", () => {
  test("defines --rin-code-bg and --rin-code-fg tokens matching github-light and github-dark", () => {
    const tokens1 = readFileSync(resolve(import.meta.dir, "../styles/_tokens-1.less"), "utf8");
    const tokens2 = readFileSync(resolve(import.meta.dir, "../styles/_tokens-2.less"), "utf8");
    const tokens3 = readFileSync(resolve(import.meta.dir, "../styles/_tokens-3.less"), "utf8");
    const tokens4 = readFileSync(resolve(import.meta.dir, "../styles/_tokens-4.less"), "utf8");

    expect(tokens1).toContain("--rin-code-bg: #ffffff;");
    expect(tokens1).toContain("--rin-code-fg: #24292e;");
    expect(tokens1).toMatch(/:root\.dark\s*\{[^}]*--rin-code-bg:\s*#24292e;/);
    expect(tokens1).toMatch(/:root\.dark\s*\{[^}]*--rin-code-fg:\s*#e1e4e8;/);
    expect(tokens1).toMatch(/html\[data-color-mode="dark"\]\s*\{[^}]*--rin-code-bg:\s*#24292e;/);
    expect(tokens1).toMatch(/html\[data-color-mode="dark"\]\s*\{[^}]*--rin-code-fg:\s*#e1e4e8;/);

    expect(tokens2).toMatch(
      /pre\s*\{[^}]*color:\s*var\(--rin-code-fg,\s*#24292e\);[^}]*background:\s*var\(--rin-code-bg,\s*#ffffff\);/,
    );
    expect(tokens2).toMatch(
      /:not\(pre\)\s*>\s*code\s*\{[^}]*background:\s*var\(--rin-surface-muted\);/,
    );

    expect(tokens3).toContain("color: var(--shiki-light, var(--rin-code-fg, #24292e));");
    expect(tokens3).toContain(
      "background-color: var(--shiki-light-bg, var(--rin-code-bg, #ffffff));",
    );

    expect(tokens4).toContain("color: var(--shiki-dark, var(--rin-code-fg, #e1e4e8));");
    expect(tokens4).toContain(
      "background-color: var(--shiki-dark-bg, var(--rin-code-bg, #24292e));",
    );
  });

  test("RinSegmented warning/danger/accent count tones use high-contrast color-mix tokens", () => {
    const feedback = readFileSync(resolve(import.meta.dir, "../styles/feedback.less"), "utf8");
    const segBlock = feedback.match(/\.rin-segmented-count\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(segBlock).toContain(
      "background: color-mix(in srgb, var(--rin-warning) 14%, var(--rin-surface));",
    );
    expect(segBlock).toContain(
      "color: color-mix(in srgb, var(--rin-warning) 72%, var(--rin-text));",
    );
    expect(segBlock).toContain(
      "background: color-mix(in srgb, var(--rin-danger) 12%, var(--rin-surface));",
    );
    expect(segBlock).toContain(
      "color: color-mix(in srgb, var(--rin-danger) 78%, var(--rin-text));",
    );
    expect(segBlock).not.toContain("color: #fff;");
  });

  test("does not clip rounded borders on .rin-live-frame or prose SVG images", () => {
    const tokens2 = readFileSync(resolve(import.meta.dir, "../styles/_tokens-2.less"), "utf8");
    const liveFrameBlock = tokens2.match(/\.rin-live-frame\s*\{[\s\S]*?\n\s*\}/)?.[0] ?? "";
    expect(liveFrameBlock).toContain("border-radius: 0;");
    expect(liveFrameBlock).not.toContain("var(--rin-radius-md)");

    expect(tokens2).toContain('&[src$=".svg" i]');
    expect(tokens2).toContain('&[src*=".svg?" i]');
    expect(tokens2).toContain('&[src*=".svg#" i]');
  });
});
