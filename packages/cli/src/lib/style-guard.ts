import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

export interface StyleGuardViolation {
  readonly file: string;
  readonly line: number;
  readonly code: "left-border" | "inset-left-shadow" | "rounded-left-border";
  readonly declaration: string;
  readonly message: string;
}

export interface StyleGuardResult {
  readonly ok: boolean;
  readonly scannedFiles: number;
  readonly violations: readonly StyleGuardViolation[];
}

interface ParsedDecl {
  readonly prop: string;
  readonly value: string;
  readonly line: number;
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

const ALLOW_RE = /\/\*\s*allow-left-border\s*:\s*([^\s*][\s\S]*?)\*\//i;
const ZERO_RE = /^[+-]?0(?:\.0+)?(?:px|rem|em|vw|vh|%)?$/i;
const RESET_BORDER_RE = /^(?:0(?:px|rem|em)?|none)$/i;
const LENGTH_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|vw|vh|%)?$/i;

const isZero = (token: string): boolean => ZERO_RE.test(token.trim());
const stripImportant = (v: string): string => v.replace(/!\s*important\b/gi, "").trim();

function splitTopLevelCommas(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts;
}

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
    if (lengths[0] && lengths[1] && !isZero(lengths[0]) && isZero(lengths[1])) return true;
  }
  return false;
}

function hasNonZeroLeftRadius(declarations: readonly ParsedDecl[]): boolean {
  for (const decl of declarations) {
    const val = stripImportant(decl.value);
    if (!val) continue;
    if (LEFT_RADIUS_PROPS.has(decl.prop)) {
      const first = val.split(/\s+/)[0] ?? "";
      if (first && !isZero(first)) return true;
    } else if (decl.prop === "border-radius") {
      const corners = (val.split("/")[0]?.trim() ?? "").split(/\s+/).filter(Boolean);
      if (corners.length === 0) continue;
      const topLeft = corners[0]!;
      const bottomLeft =
        corners.length === 1 ? topLeft : corners.length <= 3 ? corners[1]! : corners[3]!;
      if (!isZero(topLeft) || !isZero(bottomLeft)) return true;
    }
  }
  return false;
}

function hasAllowEscapeHatch(lines: readonly string[], line: number): boolean {
  if (ALLOW_RE.test(lines[line - 1] ?? "")) return true;
  for (let idx = line - 2; idx >= 0; idx -= 1) {
    const prev = lines[idx]!.trim();
    if (prev) return ALLOW_RE.test(prev);
  }
  return false;
}

function parseRuleBlocks(css: string, startLine: number): ParsedDecl[][] {
  const blocks: ParsedDecl[][] = [];
  const stack: ParsedDecl[][] = [];
  let line = startLine;
  let buf = "";
  let declLine = startLine;
  let quote: string | null = null;
  let paren = 0;

  const flush = () => {
    const trimmed = buf.trim();
    buf = "";
    const top = stack[stack.length - 1];
    const colon = trimmed.indexOf(":");
    if (!top || colon <= 0) return;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const value = trimmed.slice(colon + 1).trim();
    if (prop && value && !prop.startsWith("@") && !prop.includes(" ")) {
      top.push({ prop, value, line: declLine });
    }
  };

  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i]!;
    const next = css[i + 1] ?? "";
    if (quote) {
      if (ch === "\\") {
        buf += ch + next;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      if (ch === "\n") line += 1;
      buf += ch;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = css.indexOf("*/", i + 2);
      const slice = end === -1 ? css.slice(i) : css.slice(i, end + 2);
      for (const c of slice) if (c === "\n") line += 1;
      i = end === -1 ? css.length : end + 1;
      continue;
    }
    if (ch === "/" && next === "/" && css[i - 1] !== ":") {
      const nl = css.indexOf("\n", i + 2);
      i = nl === -1 ? css.length : nl - 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      if (!buf.trim()) declLine = line;
      buf += ch;
      continue;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")" && paren > 0) paren -= 1;
    if (ch === "{" && paren === 0) {
      buf = "";
      stack.push([]);
      continue;
    }
    if (ch === "}" && paren === 0) {
      flush();
      const done = stack.pop();
      if (done) blocks.push(done);
      continue;
    }
    if (ch === ";" && paren === 0) {
      flush();
      continue;
    }
    if (ch === "\n") {
      line += 1;
      if (buf) buf += " ";
      continue;
    }
    if (!buf.trim() && ch.trim()) declLine = line;
    buf += ch;
  }
  return blocks;
}

export function checkStylesheetSource(
  file: string,
  source: string,
  startLine = 1,
): StyleGuardViolation[] {
  const lines = source.split("\n");
  const violations: StyleGuardViolation[] = [];
  for (const decls of parseRuleBlocks(source, startLine)) {
    const roundedLeft = hasNonZeroLeftRadius(decls);
    for (const decl of decls) {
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
      } else if (!hasAllowEscapeHatch(lines, decl.line - startLine + 1)) {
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
  return violations;
}

export function checkVueSourceStyles(file: string, vueSource: string): StyleGuardViolation[] {
  const violations: StyleGuardViolation[] = [];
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
    if (ext === ".less" || ext === ".css" || ext === ".vue") out.push(full);
  }
}

export function runStyleGuard(root: string): StyleGuardResult {
  const files: string[] = [];
  for (const sub of SCAN_ROOTS) {
    const dir = join(root, sub);
    if (existsSync(dir) && statSync(dir).isDirectory()) collectStyleFiles(dir, files);
  }
  files.sort();
  const violations = files.flatMap((full) => {
    const rel = relative(root, full).replace(/\\/g, "/");
    const content = readFileSync(full, "utf8");
    return full.endsWith(".vue")
      ? checkVueSourceStyles(rel, content)
      : checkStylesheetSource(rel, content);
  });
  return { ok: violations.length === 0, scannedFiles: files.length, violations };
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
