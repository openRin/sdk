import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCheckStylesArgs } from "../commands/check-styles.ts";
import {
  checkStylesheetSource,
  checkTemplateSourceStyles,
  checkVueSourceStyles,
  formatStyleGuardReport,
  runStyleGuard,
} from "../lib/style-guard.ts";

describe("style-guard", () => {
  test("fails on border-left and border-inline-start declarations", () => {
    const violations = checkStylesheetSource(
      "test.less",
      `.box {\n  border-left: 2px solid red;\n  border-inline-start: 3px solid var(--rin-accent);\n}`,
    );
    expect(violations).toHaveLength(2);
    expect(violations[0]?.code).toBe("left-border");
    expect(violations[0]?.line).toBe(2);
    expect(violations[1]?.code).toBe("left-border");
    expect(violations[1]?.line).toBe(3);
  });

  test("fails on inset left-bar box-shadow hacks", () => {
    const violations = checkStylesheetSource(
      "test.less",
      `.row {\n  box-shadow: inset 2px 0 0 var(--accent);\n}\n.row2 {\n  box-shadow: inset 3px 0 0 0 var(--rin-accent), 0 0 0 1px var(--rin-border);\n}`,
    );
    expect(violations).toHaveLength(2);
    expect(violations[0]?.code).toBe("inset-left-shadow");
    expect(violations[0]?.line).toBe(2);
    expect(violations[1]?.code).toBe("inset-left-shadow");
    expect(violations[1]?.line).toBe(5);
  });

  test("allows uniform full-perimeter inset box-shadow rings and explicit border-left resets", () => {
    const violations = checkStylesheetSource(
      "test.less",
      `.ring {\n  box-shadow: inset 0 0 0 1px var(--accent);\n}\n.reset {\n  border-left: 0;\n  border-left: none;\n  border-inline-start: 0;\n  border-inline-start: none;\n  border-left-width: 0;\n}`,
    );
    expect(violations).toEqual([]);
  });

  test("allows left border with allow-left-border comment when left corners have zero radius", () => {
    const singleLine = checkStylesheetSource(
      "prose.less",
      `blockquote { /* allow-left-border: blockquote */ border-left: 3px solid var(--rin-border); border-radius: 0 0.5rem 0.5rem 0; }`,
    );
    expect(singleLine).toEqual([]);

    const multiLine = checkStylesheetSource(
      "prose.less",
      `blockquote {\n  /* allow-left-border: prose citation */\n  border-left: 3px solid var(--rin-border);\n  padding-left: 1rem;\n}`,
    );
    expect(multiLine).toEqual([]);
  });

  test("unconditionally fails when rounded left corners are combined with left border, even with escape hatch", () => {
    const roundedAll = checkStylesheetSource(
      "bad.less",
      `.rounded { /* allow-left-border: attempt */ border-left: 2px solid red; border-radius: 0.375rem; }`,
    );
    expect(roundedAll).toHaveLength(1);
    expect(roundedAll[0]?.code).toBe("rounded-left-border");

    const roundedToken = checkStylesheetSource(
      "bad.less",
      `.rounded {\n  /* allow-left-border: attempt */\n  border-left: 2px solid red;\n  border-radius: var(--rin-radius-md);\n}`,
    );
    expect(roundedToken).toHaveLength(1);
    expect(roundedToken[0]?.code).toBe("rounded-left-border");

    const roundedCornerProp = checkStylesheetSource(
      "bad.less",
      `.rounded {\n  /* allow-left-border: attempt */\n  border-left: 2px solid red;\n  border-top-left-radius: 4px;\n}`,
    );
    expect(roundedCornerProp).toHaveLength(1);
    expect(roundedCornerProp[0]?.code).toBe("rounded-left-border");
  });

  test("rejects empty allow-left-border reason", () => {
    const violations = checkStylesheetSource(
      "empty-reason.less",
      `.quote {\n  /* allow-left-border:   */\n  border-left: 3px solid gray;\n}`,
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]?.code).toBe("left-border");
  });

  test("scans <style> blocks inside .vue files with accurate line numbers", () => {
    const vue = [
      "<template><div class='a' /></template>",
      "<script setup lang='ts'>",
      "const x = 1;",
      "</script>",
      "<style scoped lang='less'>",
      ".a {",
      "  box-shadow: inset 3px 0 0 var(--rin-accent);",
      "}",
      "</style>",
    ].join("\n");
    const violations = checkVueSourceStyles("Comp.vue", vue);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.line).toBe(7);
    expect(violations[0]?.code).toBe("inset-left-shadow");
  });

  test("runStyleGuard scans packages/plugins/src and skips dist/node_modules", () => {
    const root = mkdtempSync(join(tmpdir(), "rin-style-guard-"));
    try {
      mkdirSync(join(root, "packages", "demo", "src"), { recursive: true });
      mkdirSync(join(root, "packages", "demo", "dist"), { recursive: true });
      writeFileSync(
        join(root, "packages", "demo", "src", "ok.less"),
        `.ok { box-shadow: inset 0 0 0 1px var(--rin-accent); }\n`,
      );
      writeFileSync(
        join(root, "packages", "demo", "dist", "ignored.css"),
        `.ignored { border-left: 3px solid red; }\n`,
      );

      const clean = runStyleGuard(root);
      expect(clean.ok).toBe(true);
      expect(clean.scannedFiles).toBe(1);
      expect(formatStyleGuardReport(clean)).toContain("All style checks passed");

      writeFileSync(
        join(root, "packages", "demo", "src", "bad.css"),
        `.bad { border-left: 2px solid red; }\n`,
      );
      const dirty = runStyleGuard(root);
      expect(dirty.ok).toBe(false);
      expect(dirty.violations).toHaveLength(1);
      expect(dirty.violations[0]?.file).toBe("packages/demo/src/bad.css");
      expect(formatStyleGuardReport(dirty)).toContain("violations=1");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("parseCheckStylesArgs parses --cwd and --json", () => {
    expect(parseCheckStylesArgs("/repo", [])).toEqual({ cwd: "/repo", json: false });
    expect(parseCheckStylesArgs("/repo", ["--json", "--cwd", "sub"])).toEqual({
      cwd: "/repo/sub",
      json: true,
    });
    expect(parseCheckStylesArgs("/repo", ["--cwd=sub"])).toEqual({
      cwd: "/repo/sub",
      json: false,
    });
  });

  test("flags outline and outline-offset on input, textarea, select, and combobox controls", () => {
    const css = [
      ".rin-input, .rin-textarea {",
      "  &:focus-visible {",
      "    outline: 2px solid var(--rin-accent);",
      "    outline-offset: 2px;",
      "  }",
      "}",
      ".admin-editor-textarea {",
      "  &:focus-visible {",
      "    outline: 2px solid var(--rin-accent);",
      "    outline-offset: -2px;",
      "  }",
      "}",
      ".rin-select-trigger {",
      "  &:focus-visible {",
      "    outline: 2px solid var(--rin-accent);",
      "    outline-offset: 2px;",
      "  }",
      "}",
      ".tz-combobox-control {",
      "  &:has(> .tz-combobox-input:focus-visible) {",
      "    outline: 2px solid var(--rin-accent);",
      "    outline-offset: 2px;",
      "  }",
      "}",
      "input:focus { outline-width: 2px; }",
      "textarea:focus-visible { outline-style: solid; }",
      "select:focus { outline: 1px solid blue; }",
      ".rin-input { outline-offset: 2px; }",
    ].join("\n");
    const violations = checkStylesheetSource("inputs.less", css);
    expect(violations.every((v) => v.code === "input-focus-outline")).toBe(true);
    expect(violations.length).toBe(12);
  });

  test("flags hard inset box-shadow rings on focused inputs", () => {
    const violations = checkStylesheetSource(
      "inset.less",
      "input:focus { box-shadow: inset 0 0 0 2px var(--rin-accent); }",
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]?.code).toBe("input-focus-inset-ring");
  });

  test("flags ring-offset-*, outline-offset-*, and ring-inset utilities on Vue/TSX inputs only", () => {
    const vue = [
      "<template>",
      '  <input class="focus:ring-offset-2 border" />',
      '  <textarea class="focus-visible:outline-offset-2" />',
      '  <RinInput class="focus:ring-inset" />',
      '  <button class="focus:ring-offset-2">OK</button>',
      '  <input type="checkbox" class="focus:ring-offset-2" />',
      "</template>",
    ].join("\n");
    const vueViolations = checkVueSourceStyles("Form.vue", vue);
    expect(vueViolations).toHaveLength(3);
    expect(vueViolations.map((v) => v.line)).toEqual([2, 3, 4]);
    expect(vueViolations.every((v) => v.code === "input-focus-utility")).toBe(true);

    const tsxViolations = checkTemplateSourceStyles(
      "Field.tsx",
      'export const F = () => <input className="focus:ring-offset-2" />;',
    );
    expect(tsxViolations).toHaveLength(1);
    expect(tsxViolations[0]?.code).toBe("input-focus-utility");
  });

  test("allows soft outer focus glow, non-input focus outlines, forced-colors, and valid escape hatches", () => {
    const css = [
      ".rin-input:focus-visible {",
      "  outline: none;",
      "  border-color: var(--rin-accent);",
      "  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rin-accent) 16%, transparent);",
      "}",
      ".rin-input { outline-offset: 0; }",
      "select:focus { border-color: var(--rin-accent); }",
      ".rin-btn:focus-visible { outline: 2px solid var(--rin-accent); outline-offset: 2px; }",
      ".rin-select-option:focus-visible { outline: 2px solid var(--rin-accent); outline-offset: -2px; }",
      ".rin-search-clear:focus-visible { outline: 2px solid var(--rin-accent); outline-offset: 2px; }",
      ".rin-search-submit:focus-visible { outline: 2px solid var(--rin-accent); outline-offset: 2px; }",
      ".rin-search-card:focus-visible { outline: 2px solid var(--rin-accent); outline-offset: 2px; }",
      ".rin-image-picker-item:focus-visible { outline: 2px solid var(--rin-accent); outline-offset: 2px; }",
      'input[type="checkbox"]:focus-visible { outline: 2px solid var(--rin-accent); outline-offset: 2px; }',
      ":where(html.theme-classic) :where(:focus-visible) { outline: 2px solid var(--classic-theme); outline-offset: 2px; }",
      "@media (forced-colors: active) {",
      "  .rin-input:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }",
      "}",
      ".special-input:focus-visible {",
      "  /* allow-input-focus-outline: high-contrast editor frame */",
      "  outline: 2px solid var(--rin-accent);",
      "}",
    ].join("\n");
    expect(checkStylesheetSource("ok.less", css)).toEqual([]);

    const emptyReason = checkStylesheetSource(
      "empty.less",
      ".special-input:focus-visible {\n  /* allow-input-focus-outline:   */\n  outline: 2px solid red;\n}",
    );
    expect(emptyReason).toHaveLength(1);
    expect(emptyReason[0]?.code).toBe("input-focus-outline");
  });

  test("handles Less @{var} interpolation without corrupting rule parsing", () => {
    const css = [
      "@prefix: rin;",
      ".@{prefix}-btn:focus-visible { outline: 2px solid red; outline-offset: 2px; }",
      ".@{prefix}-input:focus-visible { outline: 2px solid red; }",
    ].join("\n");
    const violations = checkStylesheetSource("interp.less", css);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.line).toBe(3);
    expect(violations[0]?.code).toBe("input-focus-outline");
  });

  test("catches negated non-text input selectors like input:not([type='checkbox']):focus", () => {
    const css = 'input:not([type="checkbox"]):focus { outline: 2px solid red; }\n';
    const violations = checkStylesheetSource("negated.less", css);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.code).toBe("input-focus-outline");
  });
});
