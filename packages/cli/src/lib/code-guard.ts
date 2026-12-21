import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import {
  CODE_PATTERN_RULES,
  type CodeGuardResult,
  type CodeGuardViolation,
  hasAllowGuardComment,
  stripCommentsAndStrings,
  stripCommentsKeepStrings,
  stripCssComments,
  stripStringsKeepComments,
  TAILWIND_IMPORT_RE,
} from "./code-guard-rules.ts";
import { assertNoBareUiStyleImport } from "./css-guard.ts";

export type { CodeGuardResult, CodeGuardRuleId, CodeGuardViolation } from "./code-guard-rules.ts";

const CODE_SCAN_ROOTS = ["packages", "plugins", "src"] as const;
const MJS_SCAN_ROOTS = ["packages", "plugins", "src", "scripts", "tests"] as const;

const SKIP_DIRS = new Set([
  "dist",
  "node_modules",
  ".rin",
  ".rin-plugins",
  ".generated-docs",
  "doc_build",
  ".git",
  ".turbo",
  ".wrangler",
  ".vite",
  "coverage",
]);

const NON_RUNTIME_PATH_RE =
  /(?:^|\/)(?:__tests__|self-host|scripts|generated)\/|(?:^|\/)packages\/cli\/|(?:^|\/)src\/deploy\/|(?:^|\/)deploy-hooks[^/]*\.ts$|\.(?:test|spec)\.[cm]?[jt]sx?$/;

const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".vue"]);
const STYLE_EXTS = new Set([".less", ".css", ".vue"]);

function normalizeRel(file: string): string {
  return file.replace(/\\/g, "/");
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function firstLineSnippet(lines: readonly string[], line: number): string {
  return (lines[line - 1] ?? "").trim().slice(0, 120);
}

function extractVueBlocks(
  vueSource: string,
  tag: "script" | "style",
): Array<{ content: string; startLine: number }> {
  const blocks: Array<{ content: string; startLine: number }> = [];
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi");
  for (let m = re.exec(vueSource); m; m = re.exec(vueSource)) {
    const openEnd = m.index + m[0].indexOf(">") + 1;
    const startLine = lineNumberAt(vueSource, openEnd);
    blocks.push({ content: m[1] ?? "", startLine });
  }
  return blocks;
}

function extractBalancedBraceBody(source: string, openBraceIdx: number): string {
  let depth = 0;
  for (let i = openBraceIdx; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openBraceIdx + 1, i);
    }
  }
  return source.slice(openBraceIdx + 1);
}

const SETTINGS_SECTION_CALL_RE = /\bcreateJsonSettingsSection\s*(?:<[^>{]+>)?\s*\(\s*\{/g;
const SETTINGS_SCOPE_DECL_RE = /\b(?:cacheScope|resolveCacheScope|affectsPublicSite)\s*(?::|\()/;
const NEW_ROUTER_RE = /\bnew\s+Router\b/;
const MUTATING_ROUTE_RE = /\b(?:app|router|sub|authed)\.(?:post|put|patch|delete)\s*\(\s*["'`][/*]/;
const ROUTE_SCOPE_DECL_RE = /\b(?:cacheScopeMiddleware|setCacheScope)\s*\(/;

function checkStructuralGuards(
  file: string,
  keepStrings: string,
  stripStrings: string,
  fullLines: readonly string[],
  startLine: number,
  out: CodeGuardViolation[],
): void {
  SETTINGS_SECTION_CALL_RE.lastIndex = 0;
  for (
    let m = SETTINGS_SECTION_CALL_RE.exec(keepStrings);
    m;
    m = SETTINGS_SECTION_CALL_RE.exec(keepStrings)
  ) {
    const openBraceIdx = m.index + m[0].length - 1;
    const body = extractBalancedBraceBody(stripStrings, openBraceIdx);
    if (!SETTINGS_SCOPE_DECL_RE.test(body)) {
      const line = startLine + lineNumberAt(keepStrings, m.index) - 1;
      if (hasAllowGuardComment(fullLines, line, "require-settings-cache-scope")) continue;
      out.push({
        file,
        line,
        rule: "require-settings-cache-scope",
        snippet: firstLineSnippet(fullLines, line),
        message:
          'createJsonSettingsSection() must declare cacheScope ("none" | "full" | ...), affectsPublicSite, or resolveCacheScope().',
      });
    }
  }

  if (NEW_ROUTER_RE.test(stripStrings) && !ROUTE_SCOPE_DECL_RE.test(stripStrings)) {
    const routeMatch = MUTATING_ROUTE_RE.exec(keepStrings);
    if (routeMatch) {
      const line = startLine + lineNumberAt(keepStrings, routeMatch.index) - 1;
      if (!hasAllowGuardComment(fullLines, line, "require-route-cache-scope")) {
        out.push({
          file,
          line,
          rule: "require-route-cache-scope",
          snippet: firstLineSnippet(fullLines, line),
          message:
            "Routers with mutating routes (post/put/patch/delete) must declare cacheScopeMiddleware() or setCacheScope().",
        });
      }
    }
  }
}

function checkCodeBlock(
  file: string,
  blockSource: string,
  fullLines: readonly string[],
  startLine: number,
  options: { includeEmptyCatchAndRuntime: boolean; out: CodeGuardViolation[] },
): void {
  const keepStrings = stripCommentsKeepStrings(blockSource);
  const stripStrings = stripCommentsAndStrings(blockSource);
  const keepCommentsStripStrings = stripStringsKeepComments(blockSource);

  for (const rule of CODE_PATTERN_RULES) {
    if (!options.includeEmptyCatchAndRuntime && rule.id !== "no-password-name-attr") continue;
    if (rule.appliesTo && !rule.appliesTo(file)) continue;
    const target =
      rule.mode === "keep-strings"
        ? keepStrings
        : rule.mode === "keep-comments-strip-strings"
          ? keepCommentsStripStrings
          : stripStrings;
    const re = new RegExp(rule.regex.source, rule.regex.flags);
    for (let m = re.exec(target); m; m = re.exec(target)) {
      const line = startLine + lineNumberAt(target, m.index) - 1;
      if (rule.allowOptOut && hasAllowGuardComment(fullLines, line, rule.id)) continue;
      options.out.push({
        file,
        line,
        rule: rule.id,
        snippet: firstLineSnippet(fullLines, line),
        message: rule.message,
      });
    }
  }

  if (options.includeEmptyCatchAndRuntime) {
    checkStructuralGuards(file, keepStrings, stripStrings, fullLines, startLine, options.out);
  }
}

function checkStyleBlock(
  file: string,
  styleSource: string,
  fullLines: readonly string[],
  startLine: number,
  out: CodeGuardViolation[],
): void {
  try {
    assertNoBareUiStyleImport(styleSource, file);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const bareMatch = /@import\s*(?:\([^)]*\)\s*)?(?:url\(\s*)?["']?@openrin\/ui\/styles\//i.exec(
      stripCssComments(styleSource),
    );
    const line = bareMatch ? startLine + lineNumberAt(styleSource, bareMatch.index) - 1 : startLine;
    out.push({
      file,
      line,
      rule: "no-bare-ui-style-import",
      snippet: firstLineSnippet(fullLines, line),
      message: msg,
    });
  }

  const uncommented = stripCssComments(styleSource);
  TAILWIND_IMPORT_RE.lastIndex = 0;
  for (let m = TAILWIND_IMPORT_RE.exec(uncommented); m; m = TAILWIND_IMPORT_RE.exec(uncommented)) {
    const line = startLine + lineNumberAt(uncommented, m.index) - 1;
    out.push({
      file,
      line,
      rule: "no-tailwind-import",
      snippet: firstLineSnippet(fullLines, line),
      message: "Tailwind CSS imports are forbidden; use pure .less with var(--rin-*) tokens.",
    });
  }
}

export function checkCodeSource(file: string, source: string): CodeGuardViolation[] {
  const normalized = normalizeRel(file);
  const ext = extname(normalized).toLowerCase();
  const lines = source.split("\n");
  const out: CodeGuardViolation[] = [];
  const isNonRuntime = NON_RUNTIME_PATH_RE.test(normalized);

  if (ext === ".vue") {
    if (!isNonRuntime) {
      // Check template for name="password"
      const withoutStyles = source.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) =>
        m.replace(/[^\n]/g, " "),
      );
      checkCodeBlock(normalized, withoutStyles, lines, 1, {
        includeEmptyCatchAndRuntime: false,
        out,
      });
      for (const script of extractVueBlocks(source, "script")) {
        checkCodeBlock(normalized, script.content, lines, script.startLine, {
          includeEmptyCatchAndRuntime: true,
          out,
        });
      }
    }
    for (const style of extractVueBlocks(source, "style")) {
      checkStyleBlock(normalized, style.content, lines, style.startLine, out);
    }
    return out;
  }

  if (CODE_EXTS.has(ext) && !isNonRuntime) {
    checkCodeBlock(normalized, source, lines, 1, {
      includeEmptyCatchAndRuntime: true,
      out,
    });
  } else if (STYLE_EXTS.has(ext)) {
    checkStyleBlock(normalized, source, lines, 1, out);
  }

  return out;
}

function walkFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const lst = lstatSync(full);
    if (lst.isSymbolicLink()) continue;
    if (lst.isDirectory()) {
      walkFiles(full, out);
      continue;
    }
    out.push(full);
  }
}

export function runCodeGuard(root: string): CodeGuardResult {
  const violations: CodeGuardViolation[] = [];
  const visited = new Set<string>();
  const runtimeFiles: string[] = [];

  for (const sub of CODE_SCAN_ROOTS) {
    const dir = join(root, sub);
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      const found: string[] = [];
      walkFiles(dir, found);
      for (const f of found) {
        if (!visited.has(f)) {
          visited.add(f);
          runtimeFiles.push(f);
        }
      }
    }
  }

  const workerHooks = join(root, "worker-hooks.ts");
  if (existsSync(workerHooks) && statSync(workerHooks).isFile()) {
    runtimeFiles.push(workerHooks);
    visited.add(workerHooks);
  }

  runtimeFiles.sort();
  let scannedFiles = 0;

  for (const full of runtimeFiles) {
    const ext = extname(full).toLowerCase();
    if (!CODE_EXTS.has(ext) && !STYLE_EXTS.has(ext)) continue;
    const rel = normalizeRel(relative(root, full));
    if (ext !== ".vue" && CODE_EXTS.has(ext) && NON_RUNTIME_PATH_RE.test(rel)) continue;
    const source = readFileSync(full, "utf8");
    scannedFiles += 1;
    violations.push(...checkCodeSource(rel, source));
  }

  // Dedicated .mjs scan across code + scripts + tests
  const mjsSeen = new Set<string>();
  const mjsFiles: string[] = [];
  for (const sub of MJS_SCAN_ROOTS) {
    const dir = join(root, sub);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    const found: string[] = [];
    walkFiles(dir, found);
    for (const f of found) {
      if (f.toLowerCase().endsWith(".mjs") && !mjsSeen.has(f)) {
        mjsSeen.add(f);
        mjsFiles.push(f);
      }
    }
  }
  mjsFiles.sort();
  for (const full of mjsFiles) {
    const rel = normalizeRel(relative(root, full));
    violations.push({
      file: rel,
      line: 1,
      rule: "no-mjs-files",
      snippet: rel,
      message: "Use .ts or .js instead of .mjs source files.",
    });
  }

  return { ok: violations.length === 0, scannedFiles, violations };
}

export function formatCodeGuardReport(result: CodeGuardResult): string {
  if (result.ok) {
    return `[check-guards] scannedFiles=${result.scannedFiles}\n✓ All guard checks passed (0 issues).`;
  }
  return [
    `[check-guards] scannedFiles=${result.scannedFiles} violations=${result.violations.length}`,
    ...result.violations.map(
      (v) => `  ✗ ${v.file}:${v.line} [${v.rule}] ${v.snippet}\n    ${v.message}`,
    ),
  ].join("\n");
}
