import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "vue/compiler-sfc";

const uiRoot = resolve(import.meta.dir, "..");

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const a = relativeLuminance(hexToRgb(hexA));
  const b = relativeLuminance(hexToRgb(hexB));
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

function extractCssBlock(source: string, selector: string): string {
  const idx = source.indexOf(selector);
  expect(idx).toBeGreaterThanOrEqual(0);
  const open = source.indexOf("{", idx);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`Unclosed CSS block for ${selector}`);
}

function extractVar(block: string, name: string): string {
  const match = block.match(new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{6})`));
  if (!match?.[1]) throw new Error(`Missing hex token ${name}`);
  return match[1];
}

describe("RinInput and RinTextarea design-system contracts", () => {
  test("RinInput disables inheritAttrs, splits wrapper/input attrs, and wires accessible error/hint/toggles", () => {
    const source = readFileSync(resolve(uiRoot, "components/RinInput.vue"), "utf8");
    const { descriptor } = parse(source, { filename: "RinInput.vue" });
    const script = descriptor.scriptSetup?.content ?? "";
    const tpl = descriptor.template?.content ?? "";

    expect(script).toContain("inheritAttrs: false");
    expect(script).toContain("wrapperAttrs");
    expect(script).toContain("inputAttrs");
    expect(tpl).toContain('v-bind="wrapperAttrs"');
    expect(tpl).toContain('v-bind="inputAttrs"');
    expect(tpl).toContain(":aria-invalid=\"props.error ? 'true' : undefined\"");
    expect(tpl).toContain(':aria-describedby="describedBy"');
    expect(tpl).toContain(":aria-required=\"props.required ? 'true' : undefined\"");
    expect(tpl).toContain('role="alert"');
    expect(tpl).toContain("rin-field-hint");
    expect(tpl).toContain("rin-field-required");
    expect(tpl).toContain(":aria-pressed=\"passwordVisible ? 'true' : 'false'\"");
    expect(tpl).toContain("handleClear");
    expect(script).toContain("defineExpose");
  });

  test("RinTextarea disables inheritAttrs, forwards native attrs, and wires accessible error/hint", () => {
    const source = readFileSync(resolve(uiRoot, "components/RinTextarea.vue"), "utf8");
    const { descriptor } = parse(source, { filename: "RinTextarea.vue" });
    const script = descriptor.scriptSetup?.content ?? "";
    const tpl = descriptor.template?.content ?? "";

    expect(script).toContain("inheritAttrs: false");
    expect(tpl).toContain('v-bind="wrapperAttrs"');
    expect(tpl).toContain('v-bind="textareaAttrs"');
    expect(tpl).toContain(":aria-invalid=\"props.error ? 'true' : undefined\"");
    expect(tpl).toContain(':aria-describedby="describedBy"');
    expect(tpl).toContain(":aria-required=\"props.required ? 'true' : undefined\"");
    expect(tpl).toContain('role="alert"');
    expect(tpl).toContain("rin-field-hint");
    expect(tpl).toContain("rin-field-required");
  });
});

describe("Control border WCAG 1.4.11 contrast and input states", () => {
  test("--rin-control-border meets >= 3:1 contrast against surface and bg in light and dark modes", () => {
    const tokens = readFileSync(resolve(uiRoot, "styles/_tokens-1.less"), "utf8");
    const light = extractCssBlock(tokens, ":root {");
    const dark = extractCssBlock(tokens, ":root.dark {");

    const lightBorder = extractVar(light, "--rin-control-border");
    const lightSurface = extractVar(light, "--rin-surface");
    const lightBg = extractVar(light, "--rin-bg");
    expect(contrastRatio(lightBorder, lightSurface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(lightBorder, lightBg)).toBeGreaterThanOrEqual(3);

    const darkBorder = extractVar(dark, "--rin-control-border");
    const darkSurface = extractVar(dark, "--rin-surface");
    const darkBg = extractVar(dark, "--rin-bg");
    expect(contrastRatio(darkBorder, darkSurface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(darkBorder, darkBg)).toBeGreaterThanOrEqual(3);
  });

  test("_controls-web-input.less defines hover, disabled, read-only, invalid, single focus ring, forced-colors, and mobile 16px/44px", () => {
    const css = readFileSync(resolve(uiRoot, "styles/_controls-web-input.less"), "utf8");
    expect(css).toContain("&:hover:not(:disabled):not(:read-only)");
    expect(css).toContain("cursor: not-allowed;");
    expect(css).toContain("&:read-only:not(:disabled)");
    expect(css).toContain('&[aria-invalid="true"]');
    expect(css).toContain("box-shadow: 0 0 0 3px var(--rin-focus-ring);");
    expect(css).toMatch(/&:focus,\s*&:focus-visible\s*\{[^}]*outline:\s*none;/);
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain("@media (max-width: 640px), (pointer: coarse)");
    expect(css).toContain("font-size: 1rem;");
    expect(css).toContain("min-height: 2.75rem;");
    expect(css).not.toContain("text-overflow: ellipsis;");
  });
});
