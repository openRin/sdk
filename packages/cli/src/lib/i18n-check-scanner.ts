import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { extractInlineRegistrations } from "./i18n-check-inline.ts";
import { addEntryToLayer, createEmptyLayer } from "./i18n-check-layers.ts";
import { getCallArgs, type TsToken, tokenizeTs } from "./i18n-check-lexer.ts";
import type {
  CallSiteRef,
  DictionaryLayer,
  DuplicatePropertyIssue,
  ResolvedI18nCheckConfig,
  SourceRange,
} from "./i18n-check-types.ts";
import { scanVueFile } from "./i18n-check-vue.ts";

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".rin",
  ".rin-plugins",
  ".wrangler",
  ".turbo",
  ".vite",
  ".git",
  "__tests__",
  "tests",
  "coverage",
]);
const UI_KEY_PROPS = new Set([
  "labelKey",
  "titleKey",
  "descKey",
  "descriptionKey",
  "placeholderKey",
  "emptyKey",
  "subtitleKey",
  "confirmKey",
  "errorKey",
]);
const DECL_KEYWORDS = new Set([
  "function",
  "const",
  "let",
  "var",
  "type",
  "interface",
  "class",
  "import",
  "export",
]);
const SERVER_ERROR_CALL_ARG_INDEX: Readonly<Record<string, number>> = {
  validateJson: 1,
  validationErrorResponse: 1,
  localizedErrorPayload: 2,
  translateServerError: 1,
};

export interface WorkspaceScanResult {
  readonly scannedFiles: number;
  readonly callSites: CallSiteRef[];
  readonly referencedLiterals: Set<string>;
  readonly inlineLayers: DictionaryLayer[];
  readonly duplicates: DuplicatePropertyIssue[];
}

function isSourceFile(name: string): boolean {
  if (
    name.endsWith(".d.ts") ||
    name.endsWith(".test.ts") ||
    name.endsWith(".test.tsx") ||
    name.endsWith(".spec.ts") ||
    name.endsWith(".spec.tsx")
  ) {
    return false;
  }
  return name.endsWith(".ts") || name.endsWith(".tsx") || name.endsWith(".vue");
}

function walkSourceFiles(dir: string, out: string[]): void {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
  for (const entry of readdirSync(dir).sort()) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkSourceFiles(full, out);
    else if (st.isFile() && isSourceFile(entry)) out.push(full);
  }
}

function isInsideRanges(offset: number, ranges: readonly SourceRange[]): boolean {
  return ranges.some((r) => offset >= r.start && offset <= r.end);
}

function getStaticArgString(tokens: readonly TsToken[], argStartIdx: number): TsToken | null {
  const tok = tokens[argStartIdx];
  if (tok?.kind !== "string") return null;
  let nextIdx = argStartIdx + 1;
  if (tokens[nextIdx]?.kind === "ident" && tokens[nextIdx]!.value === "as") {
    nextIdx += 2;
    while (tokens[nextIdx]?.kind === "punct" && tokens[nextIdx]!.value === "<") {
      nextIdx += 1;
      while (nextIdx < tokens.length && tokens[nextIdx]!.value !== ">") nextIdx += 1;
      nextIdx += 1;
    }
  }
  const after = tokens[nextIdx];
  return after?.kind === "punct" && (after.value === "," || after.value === ")") ? tok : null;
}

function scanTokenStream(
  tokens: readonly TsToken[],
  file: string,
  lineOffset: number,
  excludedRanges: readonly SourceRange[],
  callSites: CallSiteRef[],
  referencedLiterals: Set<string>,
): void {
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (isInsideRanges(tok.start, excludedRanges)) continue;

    if (tok.kind === "template" && tok.exprs) {
      for (const expr of tok.exprs) {
        const innerTokens = tokenizeTs(expr.source);
        scanTokenStream(
          innerTokens,
          file,
          lineOffset + expr.line - 1,
          [],
          callSites,
          referencedLiterals,
        );
      }
      continue;
    }
    if (tok.kind === "string") {
      const prev = tokens[i - 1];
      const isModule = prev?.kind === "ident" && (prev.value === "from" || prev.value === "import");
      if (!isModule && tok.value.length > 0) referencedLiterals.add(tok.value);
      continue;
    }
    if (tok.kind !== "ident") continue;

    if (
      UI_KEY_PROPS.has(tok.value) &&
      tokens[i + 1]?.kind === "punct" &&
      tokens[i + 1]!.value === ":"
    ) {
      const valTok = tokens[i + 2];
      const after = tokens[i + 3];
      if (
        valTok?.kind === "string" &&
        valTok.value.includes(".") &&
        !(after?.kind === "punct" && after.value === "+") &&
        !isInsideRanges(valTok.start, excludedRanges)
      ) {
        callSites.push({
          kind: "ui",
          key: valTok.value,
          file,
          line: valTok.line + lineOffset,
          source: `${tok.value}: "${valTok.value}"`,
        });
      }
      continue;
    }

    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    if (next?.kind !== "punct" || next.value !== "(") continue;
    if (prev?.kind === "ident" && DECL_KEYWORDS.has(prev.value)) continue;

    if (tok.value === "t" || tok.value === "$t") {
      const { args, closeParenIdx } = getCallArgs(tokens, i + 1);
      if (tokens[closeParenIdx + 1]?.kind === "punct" && tokens[closeParenIdx + 1]!.value === "{") {
        continue;
      }
      const strTok = args.length >= 1 ? getStaticArgString(tokens, args[0]!) : null;
      if (strTok) {
        callSites.push({
          kind: "ui",
          key: strTok.value,
          file,
          line: strTok.line + lineOffset,
          source: `${prev?.value === "." ? "*.t" : tok.value}("${strTok.value}")`,
        });
      }
      continue;
    }

    if (tok.value === "AppError" && prev?.kind === "ident" && prev.value === "new") {
      const { args } = getCallArgs(tokens, i + 1);
      const strTok = args.length >= 3 ? getStaticArgString(tokens, args[2]!) : null;
      if (strTok) {
        callSites.push({
          kind: "server-error",
          key: strTok.value,
          file,
          line: strTok.line + lineOffset,
          source: `new AppError(..., "${strTok.value}")`,
        });
      }
      continue;
    }

    const errArgIdx = SERVER_ERROR_CALL_ARG_INDEX[tok.value];
    if (errArgIdx !== undefined) {
      const { args } = getCallArgs(tokens, i + 1);
      const strTok = args.length > errArgIdx ? getStaticArgString(tokens, args[errArgIdx]!) : null;
      if (strTok) {
        callSites.push({
          kind: "server-error",
          key: strTok.value,
          file,
          line: strTok.line + lineOffset,
          source: `${tok.value}(..., "${strTok.value}")`,
        });
      }
    }
  }
}

function buildInlineLayer(
  name: string,
  kind: "ui" | "server-error",
  file: string,
  entriesByLocale: ReadonlyMap<string, ReadonlyMap<string, { value: string; line: number }>>,
): DictionaryLayer {
  const layer = createEmptyLayer(name, kind, true);
  for (const [loc, flat] of entriesByLocale) {
    for (const [key, entry] of flat) {
      addEntryToLayer(layer, loc, key, { file, line: entry.line, value: entry.value, layer: name });
    }
  }
  return layer;
}

export function scanWorkspaceSources(
  root: string,
  config: ResolvedI18nCheckConfig,
  dictionaryFiles: ReadonlySet<string>,
): WorkspaceScanResult {
  const files: string[] = [];
  for (const relDir of config.scanDirs) walkSourceFiles(resolve(root, relDir), files);
  for (const entry of readdirSync(root).sort()) {
    if (
      !entry.endsWith(".config.ts") &&
      (entry.endsWith(".ts") || entry.endsWith(".tsx")) &&
      isSourceFile(entry)
    ) {
      const full = join(root, entry);
      if (statSync(full).isFile()) files.push(full);
    }
  }

  const uniqueFiles = [...new Set(files.map((f) => resolve(f)))].filter(
    (f) => !dictionaryFiles.has(f),
  );
  const localeSet = new Set(config.locales);
  const callSites: CallSiteRef[] = [];
  const referencedLiterals = new Set<string>();
  const inlineLayers: DictionaryLayer[] = [];
  const duplicates: DuplicatePropertyIssue[] = [];

  for (const file of uniqueFiles) {
    const source = readFileSync(file, "utf-8");
    if (file.endsWith(".vue")) {
      scanVueFile(file, source, scanTokenStream, callSites, referencedLiterals);
      continue;
    }
    const tokens = tokenizeTs(source, { jsx: file.endsWith(".tsx") });
    const inline = extractInlineRegistrations(tokens, file, localeSet);
    duplicates.push(...inline.duplicates);

    const relLabel = relative(root, file) || file;
    if (inline.ui.size > 0)
      inlineLayers.push(buildInlineLayer(`inline:${relLabel}`, "ui", file, inline.ui));
    if (inline.serverErrors.size > 0) {
      inlineLayers.push(
        buildInlineLayer(`inline-errors:${relLabel}`, "server-error", file, inline.serverErrors),
      );
    }
    scanTokenStream(tokens, file, 0, inline.excludedRanges, callSites, referencedLiterals);
  }

  return {
    scannedFiles: uniqueFiles.length,
    callSites,
    referencedLiterals,
    inlineLayers,
    duplicates,
  };
}
