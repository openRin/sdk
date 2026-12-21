import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import {
  checkInputFocusBlocks,
  checkTemplateInputUtilities,
  type InputFocusViolationCode,
} from "./style-guard-input-focus.ts";
import {
  hasAllowComment,
  isZeroLength,
  type ParsedStyleDecl,
  parseRuleBlocks,
  splitTopLevelCommas,
  stripImportant,
} from "./style-guard-parser.ts";

export interface StyleGuardViolation {
  readonly file: string;
  readonly line: number;
  readonly code:
    | "left-border"
    | "inset-left-shadow"
    | "rounded-left-border"
    | InputFocusViolationCode;
  readonly declaration: string;
  readonly message: string;
}

export interface StyleGuardResult {
  readonly ok: boolean;
  readonly scannedFiles: number;
  readonly violations: readonly StyleGuardViolation[];
}

const SCAN_ROOTS = ["packages", "plugins", "src"] as const;
const SKIP_DIRS = new Set([
  "dist",
  "node_modules",
  ".rin",
  ".rin-plugins",
  ".generated-docs",
  "doc_build",
  ".git",
  ".turbo",
]);
const LEFT_BORDER_PROPS = new Set([
  "border-left",
  "border-left-width",
  "border-left-style",
  "border-left-color",
  "border-inline-start",
  "border-inline-start-width",
  "border-inline-start-style",
  "border-inline-start-color",
]);
const LEFT_RADIUS_PROPS = new Set([
  "border-top-left-radius",
  "border-bottom-left-radius",
  "border-start-start-radius",
  "border-end-start-radius",
]);

const ALLOW_LEFT_BORDER_RE = /\/\*\s*allow-left-border\s*:\s*([^\s*][\s\S]*?)\*\//i;
const RESET_BORDER_RE = /^(?:0(?:px|rem|em)?|none)$/i;
const LENGTH_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|vw|vh|%)?$/i;
const TEST_FILE_RE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[jt]sx?$/;

function hasInsetLeftBarShadow(rawValue: string): boolean {
  for (const layer of splitTopLevelCommas(stripImportant(rawValue))) {
    if (!/\binset\b/i.test(layer)) continue;
    let flat = layer;
    for (let i = 0; i < 8; i += 1) {
      const next = flat.replace(/\([^()]*\)/g, " ");
      if (next === flat) break;
      flat = next;
    }
    const lengths = flat.split(/\s+/).filter((t) => LENGTH_RE.test(t));
    if (lengths[0] && lengths[1] && !isZeroLength(lengths[0]) && isZeroLength(lengths[1])) {
      return true;
    }
  }
  return false;
}

function hasNonZeroLeftRadius(declarations: readonly ParsedStyleDecl[]): boolean {
  for (const decl of declarations) {
    const val = stripImportant(decl.value);
    if (!val) continue;
    if (LEFT_RADIUS_PROPS.has(decl.prop)) {
      const first = val.split(/\s+/)[0] ?? "";
      if (first && !isZeroLength(first)) return true;
    } else if (decl.prop === "border-radius") {
      const corners = (val.split("/")[0]?.trim() ?? "").split(/\s+/).filter(Boolean);
      if (corners.length === 0) continue;
      const topLeft = corners[0]!;
      const bottomLeft =
        corners.length === 1 ? topLeft : corners.length <= 3 ? corners[1]! : corners[3]!;
      if (!isZeroLength(topLeft) || !isZeroLength(bottomLeft)) return true;
    }
  }
  return false;
}

export function checkStylesheetSource(
  file: string,
  source: string,
  startLine = 1,
): StyleGuardViolation[] {
  const lines = source.split("\n");
  const blocks = parseRuleBlocks(source, startLine);
  const violations: StyleGuardViolation[] = [];
  for (const block of blocks) {
    const roundedLeft = hasNonZeroLeftRadius(block.decls);
    for (const decl of block.decls) {
      let kind: "left-border" | "inset-left-shadow" | null = null;
      if (LEFT_BORDER_PROPS.has(decl.prop) && !RESET_BORDER_RE.test(stripImportant(decl.value))) {
        kind = "left-border";
      } else if (decl.prop === "box-shadow" && hasInsetLeftBarShadow(decl.value)) {
        kind = "inset-left-shadow";
      }
      if (!kind) continue;
      const declaration = `${decl.prop}: ${decl.value}`;
      if (roundedLeft) {
        violations.push({
          file,
          line: decl.line,
          code: "rounded-left-border",
          declaration,
          message:
            "Left accent borders/inset bars are unconditionally forbidden with rounded left corners.",
        });
      } else if (!hasAllowComment(lines, decl.line - startLine + 1, ALLOW_LEFT_BORDER_RE)) {
        violations.push({
          file,
          line: decl.line,
          code: kind,
          declaration,
          message:
            kind === "left-border"
              ? "Left borders are disallowed; use a uniform perimeter ring/tint (or /* allow-left-border: <reason> */ on unrounded prose)."
              : "Inset left-bar box-shadow hacks (inset <x> 0 ...) are disallowed; use a uniform perimeter ring or background tint.",
        });
      }
    }
  }
  violations.push(...checkInputFocusBlocks(file, source, startLine, blocks));
  return violations;
}

export function checkTemplateSourceStyles(file: string, source: string): StyleGuardViolation[] {
  return checkTemplateInputUtilities(file, source, 1);
}

function extractTopLevelVueTemplate(
  vueSource: string,
): { content: string; startLine: number } | null {
  const open = /<template\b[^>]*>/i.exec(vueSource);
  if (!open) return null;
  const contentStart = open.index + open[0].length;
  const closeIdx = vueSource.toLowerCase().lastIndexOf("</template>");
  if (closeIdx <= contentStart) return null;
  const startLine = vueSource.slice(0, contentStart).split("\n").length;
  return { content: vueSource.slice(contentStart, closeIdx), startLine };
}

export function checkVueSourceStyles(file: string, vueSource: string): StyleGuardViolation[] {
  const violations: StyleGuardViolation[] = [];
  const tpl = extractTopLevelVueTemplate(vueSource);
  if (tpl) violations.push(...checkTemplateInputUtilities(file, tpl.content, tpl.startLine));
  const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  for (let m = re.exec(vueSource); m; m = re.exec(vueSource)) {
    const startLine = vueSource.slice(0, m.index + m[0].indexOf(">") + 1).split("\n").length;
    violations.push(...checkStylesheetSource(file, m[1] ?? "", startLine));
  }
  return violations;
}

function collectStyleFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectStyleFiles(full, out);
      continue;
    }
    const ext = extname(entry).toLowerCase();
    if (ext === ".less" || ext === ".css" || ext === ".vue" || ext === ".tsx" || ext === ".jsx") {
      out.push(full);
    }
  }
}

export function runStyleGuard(root: string): StyleGuardResult {
  const files: string[] = [];
  for (const sub of SCAN_ROOTS) {
    const dir = join(root, sub);
    if (existsSync(dir) && statSync(dir).isDirectory()) collectStyleFiles(dir, files);
  }
  files.sort();
  let scannedFiles = 0;
  const violations = files.flatMap((full) => {
    const rel = relative(root, full).replace(/\\/g, "/");
    const ext = extname(full).toLowerCase();
    if ((ext === ".tsx" || ext === ".jsx") && TEST_FILE_RE.test(rel)) return [];
    scannedFiles += 1;
    const content = readFileSync(full, "utf8");
    if (ext === ".vue") return checkVueSourceStyles(rel, content);
    if (ext === ".tsx" || ext === ".jsx") return checkTemplateSourceStyles(rel, content);
    return checkStylesheetSource(rel, content);
  });
  return { ok: violations.length === 0, scannedFiles, violations };
}

export function formatStyleGuardReport(result: StyleGuardResult): string {
  if (result.ok) {
    return `[check-styles] scannedFiles=${result.scannedFiles}\n✓ All style checks passed (0 issues).`;
  }
  return [
    `[check-styles] scannedFiles=${result.scannedFiles} violations=${result.violations.length}`,
    ...result.violations.map(
      (v) => `  ✗ ${v.file}:${v.line} [${v.code}] ${v.declaration}\n    ${v.message}`,
    ),
  ].join("\n");
}
