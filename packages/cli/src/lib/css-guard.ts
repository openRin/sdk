import type { Plugin } from "vite";

const UI_STYLE_IMPORT_RE =
  /@import\s*(?:\(([^)]*)\)\s*)?(?:url\(\s*)?(?:"(@openrin\/ui\/styles\/(?:index|tokens|prose|reset|primitives|controls|feedback)\.less)"|'(@openrin\/ui\/styles\/(?:index|tokens|prose|reset|primitives|controls|feedback)\.less)'|(@openrin\/ui\/styles\/(?:index|tokens|prose|reset|primitives|controls|feedback)\.less))(?:\s*\))?/gi;

const REFERENCE_OPTION_RE = /\breference\b/i;

const HOST_EXEMPT_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)packages\/(?:ui|web-host|admin-app)\//,
  /(?:^|\/)node_modules\/@openrin\/(?:ui|web-host|admin-app)\//,
  /(?:^|\/)\.rin\/generated\/main\.less(?:\?|$)/,
];

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function stripLessComments(source: string): string {
  return source.replace(
    /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*/g,
    (match) => (match.startsWith("/*") || match.startsWith("//") ? "" : match),
  );
}

export function isExemptHostStylePath(filePath: string): boolean {
  const normalized = normalizePath(filePath);
  return HOST_EXEMPT_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function assertNoBareUiStyleImport(source: string, filePath: string): void {
  if (isExemptHostStylePath(filePath)) return;

  const uncommented = stripLessComments(source);
  UI_STYLE_IMPORT_RE.lastIndex = 0;

  let match: RegExpExecArray | null = UI_STYLE_IMPORT_RE.exec(uncommented);
  while (match !== null) {
    const options = match[1] ?? "";
    const specifier = match[2] ?? match[3] ?? match[4] ?? "@openrin/ui/styles/*.less";
    if (!REFERENCE_OPTION_RE.test(options)) {
      throw new Error(
        `Disallowed bare @import "${specifier}" in ${filePath}. ` +
          "The host bundle already loads @openrin/ui base styles; duplicating them bloats CSS and breaks theme cascade. " +
          "Use CSS custom properties (var(--rin-*)) directly instead, or @import (reference) if you only need Less references.",
      );
    }
    match = UI_STYLE_IMPORT_RE.exec(uncommented);
  }
}

function isStyleTransformId(id: string): boolean {
  const normalized = normalizePath(id);
  if (/\.less(?:$|\?)/.test(normalized)) return true;
  return /\.vue\?/.test(normalized) && /[?&]type=style(?:&|$)/.test(normalized);
}

export function rinCssImportGuardPlugin(): Plugin {
  return {
    name: "rin-css-import-guard",
    enforce: "pre",
    transform(code, id) {
      if (!isStyleTransformId(id)) return null;
      assertNoBareUiStyleImport(code, id);
      return null;
    },
  };
}
