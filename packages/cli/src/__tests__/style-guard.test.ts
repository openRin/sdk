import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCheckStylesArgs } from "../commands/check-styles.ts";
import {
  checkStylesheetSource,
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
});
