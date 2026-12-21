export interface ParsedStyleDecl {
  readonly prop: string;
  readonly value: string;
  readonly line: number;
}

export interface ParsedStyleBlock {
  readonly selectors: readonly string[];
  readonly inForcedColors: boolean;
  readonly decls: readonly ParsedStyleDecl[];
}

const FORCED_COLORS_RE = /^@media\b.*forced-colors\s*:\s*active/i;
const ZERO_RE = /^[+-]?0(?:\.0+)?(?:px|rem|em|vw|vh|%)?$/i;

export const isZeroLength = (token: string): boolean => ZERO_RE.test(token.trim());
export const stripImportant = (v: string): string => v.replace(/!\s*important\b/gi, "").trim();

export function splitTopLevelCommas(raw: string): string[] {
  const parts: string[] = [];
  let paren = 0;
  let bracket = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") paren += 1;
    else if (ch === ")" && paren > 0) paren -= 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "]" && bracket > 0) bracket -= 1;
    else if (ch === "," && paren === 0 && bracket === 0) {
      parts.push(raw.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(raw.slice(start).trim());
  return parts.filter(Boolean);
}

export function hasAllowComment(lines: readonly string[], line: number, pattern: RegExp): boolean {
  if (pattern.test(lines[line - 1] ?? "")) return true;
  for (let idx = line - 2; idx >= 0; idx -= 1) {
    const prev = lines[idx]!.trim();
    if (prev) return pattern.test(prev);
  }
  return false;
}

export function parseRuleBlocks(css: string, startLine: number): ParsedStyleBlock[] {
  const blocks: ParsedStyleBlock[] = [];
  const stack: Array<{ header: string; decls: ParsedStyleDecl[] }> = [];
  let line = startLine;
  let buf = "";
  let declLine = startLine;
  let quote: string | null = null;
  let paren = 0;
  let interpDepth = 0;

  const flush = () => {
    const trimmed = buf.trim();
    buf = "";
    const top = stack[stack.length - 1];
    const colon = trimmed.indexOf(":");
    if (!top || colon <= 0) return;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const value = trimmed.slice(colon + 1).trim();
    if (prop && value && !prop.startsWith("@") && !prop.includes(" ")) {
      top.decls.push({ prop, value, line: declLine });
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
    if (ch === "@" && next === "{") {
      interpDepth += 1;
      buf += "@{";
      i += 1;
      continue;
    }
    if (interpDepth > 0 && ch === "}") {
      interpDepth -= 1;
      buf += ch;
      continue;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")" && paren > 0) paren -= 1;
    if (ch === "{" && paren === 0 && interpDepth === 0) {
      stack.push({ header: buf.trim().replace(/\s+/g, " "), decls: [] });
      buf = "";
      continue;
    }
    if (ch === "}" && paren === 0 && interpDepth === 0) {
      flush();
      const done = stack.pop();
      if (done) {
        const selectors = [...stack.map((s) => s.header), done.header];
        const inForcedColors = selectors.some((s) => FORCED_COLORS_RE.test(s));
        blocks.push({ selectors, inForcedColors, decls: done.decls });
      }
      continue;
    }
    if (ch === ";" && paren === 0 && interpDepth === 0) {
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
