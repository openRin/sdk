import type { TemplateExprSlice, TsToken } from "./i18n-check-tokens.ts";

export { getCallArgs, skipBalanced, type TokenKind, type TsToken } from "./i18n-check-tokens.ts";

const REGEX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "yield",
  "await",
  "new",
  "else",
  "do",
]);
const NON_REGEX_PUNCT = new Set([")", "]", "++", "--", "<"]);
const QUOTE_AFTER_KEYWORDS = new Set(["return", "case", "typeof", "yield", "await"]);
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  r: "\r",
  t: "\t",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "`": "`",
};

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function isAsciiLetter(ch: string | undefined): boolean {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function decodeEscape(source: string, idx: number): { char: string; nextIdx: number } {
  const ch = source[idx];
  if (ch === undefined) return { char: "", nextIdx: idx };
  if (SIMPLE_ESCAPES[ch] !== undefined) return { char: SIMPLE_ESCAPES[ch]!, nextIdx: idx + 1 };
  if (ch === "u") {
    if (source[idx + 1] === "{") {
      const close = source.indexOf("}", idx + 2);
      if (close !== -1) {
        const code = Number.parseInt(source.slice(idx + 2, close), 16);
        if (!Number.isNaN(code)) return { char: String.fromCodePoint(code), nextIdx: close + 1 };
      }
    }
    const hex = source.slice(idx + 1, idx + 5);
    if (/^[0-9a-fA-F]{4}$/.test(hex)) {
      return { char: String.fromCharCode(Number.parseInt(hex, 16)), nextIdx: idx + 5 };
    }
  } else if (ch === "x") {
    const hex = source.slice(idx + 1, idx + 3);
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      return { char: String.fromCharCode(Number.parseInt(hex, 16)), nextIdx: idx + 3 };
    }
  }
  return { char: ch, nextIdx: idx + 1 };
}

function canStartRegex(prev: TsToken | undefined): boolean {
  if (!prev) return true;
  if (prev.kind === "ident") return REGEX_KEYWORDS.has(prev.value);
  return prev.kind === "punct" && !NON_REGEX_PUNCT.has(prev.value);
}

function tryScanRegex(source: string, i: number): number {
  let j = i + 1;
  let inClass = false;
  while (j < source.length) {
    const c = source[j]!;
    if (c === "\n") return -1;
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      j += 1;
      while (j < source.length && isAsciiLetter(source[j])) j += 1;
      return j;
    }
    j += 1;
  }
  return -1;
}

function scanQuoted(source: string, start: number, quote: string, startLine: number) {
  let j = start + 1;
  let out = "";
  let line = startLine;
  while (j < source.length && source[j] !== "\n") {
    const c = source[j]!;
    if (c === "\\") {
      if (source[j + 1] === "\n") {
        line += 1;
        j += 2;
        continue;
      }
      const dec = decodeEscape(source, j + 1);
      out += dec.char;
      j = dec.nextIdx;
      continue;
    }
    if (c === quote) return { closed: true, value: out, end: j + 1, line };
    out += c;
    j += 1;
  }
  return { closed: false, value: quote, end: start + 1, line: startLine };
}

function scanTemplate(source: string, start: number, startLine: number) {
  let j = start + 1;
  let out = "";
  let line = startLine;
  const exprs: TemplateExprSlice[] = [];
  while (j < source.length) {
    const c = source[j]!;
    if (c === "\\") {
      if (source[j + 1] === "\n") {
        line += 1;
        j += 2;
        continue;
      }
      const dec = decodeEscape(source, j + 1);
      out += dec.char;
      j = dec.nextIdx;
      continue;
    }
    if (c === "`") return { exprs, value: out, end: j + 1, line };
    if (c === "$" && source[j + 1] === "{") {
      j += 2;
      const exprStart = j;
      const exprLine = line;
      let depth = 1;
      while (j < source.length && depth > 0) {
        const inner = source[j]!;
        if (inner === "\n") line += 1;
        else if (inner === "\\") {
          j += 2;
          continue;
        } else if (inner === "{") depth += 1;
        else if (inner === "}") depth -= 1;
        else if (inner === "`") {
          const nested = scanTemplate(source, j, line);
          line = nested.line;
          j = nested.end;
          continue;
        } else if (inner === '"' || inner === "'") {
          j += 1;
          while (j < source.length && source[j] !== inner && source[j] !== "\n") {
            j += source[j] === "\\" ? 2 : 1;
          }
        }
        j += 1;
      }
      exprs.push({ source: source.slice(exprStart, Math.max(exprStart, j - 1)), line: exprLine });
      continue;
    }
    if (c === "\n") line += 1;
    out += c;
    j += 1;
  }
  return { exprs, value: out, end: j, line };
}

export function tokenizeTs(source: string, options?: { jsx?: boolean }): TsToken[] {
  const jsx = options?.jsx === true;
  const tokens: TsToken[] = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  while (i < len) {
    const ch = source[i]!;
    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\uFEFF") {
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") line += 1;
        i += 1;
      }
      i = Math.min(len, i + 2);
      continue;
    }
    if (ch === "/" && canStartRegex(tokens[tokens.length - 1])) {
      const end = tryScanRegex(source, i);
      if (end !== -1) {
        tokens.push({ kind: "punct", value: "/re/", line, start: i, end });
        i = end;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      const prev = tokens[tokens.length - 1];
      const isJsxApostrophe =
        jsx &&
        ch === "'" &&
        isAsciiLetter(source[i - 1]) &&
        isAsciiLetter(source[i + 1]) &&
        !(prev?.kind === "ident" && QUOTE_AFTER_KEYWORDS.has(prev.value));
      if (isJsxApostrophe) {
        tokens.push({ kind: "punct", value: "'", line, start: i, end: i + 1 });
        i += 1;
        continue;
      }
      const res = scanQuoted(source, i, ch, line);
      tokens.push({
        kind: res.closed ? "string" : "punct",
        value: res.value,
        line,
        start: i,
        end: res.end,
      });
      line = res.line;
      i = res.end;
      continue;
    }
    if (ch === "`") {
      const res = scanTemplate(source, i, line);
      tokens.push({
        kind: res.exprs.length > 0 ? "template" : "string",
        value: res.value,
        line,
        start: i,
        end: res.end,
        ...(res.exprs.length > 0 ? { exprs: res.exprs } : {}),
      });
      line = res.line;
      i = res.end;
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(source[i]!)) i += 1;
      tokens.push({ kind: "ident", value: source.slice(start, i), line, start, end: i });
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      const start = i;
      i += 1;
      while (i < len && /[0-9a-fA-FxXoObB_.]/.test(source[i]!)) i += 1;
      tokens.push({ kind: "number", value: source.slice(start, i), line, start, end: i });
      continue;
    }
    if (source.startsWith("...", i)) {
      tokens.push({ kind: "punct", value: "...", line, start: i, end: i + 3 });
      i += 3;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === "=>" || two === "++" || two === "--" || two === "?." || two === "??") {
      tokens.push({ kind: "punct", value: two, line, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    tokens.push({ kind: "punct", value: ch, line, start: i, end: i + 1 });
    i += 1;
  }

  return tokens;
}
