import {
  hasAllowComment,
  isZeroLength,
  type ParsedStyleBlock,
  splitTopLevelCommas,
  stripImportant,
} from "./style-guard-parser.ts";

export type InputFocusViolationCode =
  "input-focus-outline" | "input-focus-inset-ring" | "input-focus-utility";

export interface InputFocusViolation {
  readonly file: string;
  readonly line: number;
  readonly code: InputFocusViolationCode;
  readonly declaration: string;
  readonly message: string;
}

const ALLOW_INPUT_FOCUS_RE = /\/\*\s*allow-input-focus-outline\s*:\s*([^\s*][\s\S]*?)\*\//i;
const SAFE_OUTLINE_RE =
  /^(?:none|0(?:\.0+)?(?:px|rem|em)?|transparent|0(?:\.0+)?(?:px|rem|em)?\s+solid\s+transparent)$/i;
const FOCUS_PSEUDO_RE = /:focus(?:-visible|-within)?\b/i;
const NON_TEXT_INPUT_TYPE_RE =
  /\[\s*type\s*=\s*(?:"(?:checkbox|radio|button|submit|reset|range|file)"|'(?:checkbox|radio|button|submit|reset|range|file)'|(?:checkbox|radio|button|submit|reset|range|file))\s*\]/i;
const NON_INPUT_SUFFIX_RE =
  /(?:^|[-_])(?:btn|button|option|item|clear|submit|close|remove|icon|card|link|tab|chip|badge|pill|menu|list|dropdown|chevron|label|wrap|wrapper|overlay|checkbox|radio|switch|toggle)(?=$|[-_])/i;
const INPUT_CLASS_KEYWORD_RE =
  /(?:^|[-_])(?:input|textarea|combobox|select-trigger|search-strip|search-box|tag-picker-control|select)(?=$|[-_])/i;
const INPUT_TAG_RE = /(?:^|[\s>+~(])(?:input|textarea|select)(?=$|[\s>+~.#:[)])/i;
const TEMPLATE_TAG_RE = /<(input|textarea|select|RinInput|RinTextarea|RinSelect)(?=[\s/>])/g;
const UTILITY_CLASS_RE =
  /(?:^|[\s"'`:{])((?:[a-z0-9-[\]]+:)*(?:ring-offset-[a-z0-9.[\]-]+|outline-offset-[a-z0-9.[\]-]+|ring-inset))(?=$|[\s"'`,}])/gi;
const TAG_NON_TEXT_TYPE_RE =
  /\btype\s*=\s*(?:"(?:checkbox|radio|button|submit|reset|range|file)"|'(?:checkbox|radio|button|submit|reset|range|file)')/i;

const MAX_EXPANDED_SELECTORS = 64;

function expandNestedSelectors(rawSelectors: readonly string[]): string[] {
  const ruleHeaders = rawSelectors.filter((s) => s && !s.startsWith("@"));
  if (ruleHeaders.length === 0) return [];
  let expanded: string[] = [""];
  for (const header of ruleHeaders) {
    const branches = splitTopLevelCommas(header);
    const next: string[] = [];
    for (const parent of expanded) {
      for (const branch of branches) {
        if (!parent) next.push(branch);
        else if (branch.includes("&")) next.push(branch.replaceAll("&", parent));
        else next.push(`${parent} ${branch}`);
        if (next.length >= MAX_EXPANDED_SELECTORS) return next;
      }
    }
    expanded = next;
  }
  return expanded;
}

function extractSubjectCompound(selector: string): string {
  let paren = 0;
  let bracket = 0;
  let quote: string | null = null;
  let lastCombinator = -1;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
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
    else if (paren === 0 && bracket === 0 && /[\s>+~]/.test(ch)) {
      lastCombinator = i;
    }
  }
  return selector.slice(lastCombinator + 1).trim();
}

function isInputClassToken(cls: string): boolean {
  const name = cls.slice(1);
  if (NON_INPUT_SUFFIX_RE.test(name)) return false;
  return INPUT_CLASS_KEYWORD_RE.test(name);
}

function matchesSingleCompound(compound: string): boolean {
  const stripped = compound
    .replace(/:has\(([^()]*)\)/gi, "")
    .replace(/:not\(([^()]*)\)/gi, "")
    .replace(/@\{[^}]*\}/g, "x");
  if (NON_TEXT_INPUT_TYPE_RE.test(stripped)) return false;
  const classes = stripped.match(/\.[a-zA-Z0-9_-]+/g) ?? [];
  if (classes.some((c) => isInputClassToken(c))) return true;
  if (classes.some((c) => NON_INPUT_SUFFIX_RE.test(c.slice(1)))) return false;
  return INPUT_TAG_RE.test(stripped);
}

export function isInputControlSelector(selector: string): boolean {
  const subject = extractSubjectCompound(selector);
  if (!subject) return false;
  if (matchesSingleCompound(subject)) return true;
  const hasRe = /:has\(([^()]*)\)/gi;
  for (let m = hasRe.exec(subject); m; m = hasRe.exec(subject)) {
    const inner = m[1] ?? "";
    if (!FOCUS_PSEUDO_RE.test(inner)) continue;
    const innerSubject = extractSubjectCompound(inner);
    if (innerSubject && matchesSingleCompound(innerSubject)) return true;
  }
  return false;
}

const OUTLINE_MESSAGE =
  "Input/textarea/select controls must not use outline or outline-offset; use outline: none with border-color shift and an optional soft outer box-shadow glow (or /* allow-input-focus-outline: <reason> */).";
const INSET_RING_MESSAGE =
  "Input/textarea/select focus states must not use inset box-shadow rings; use border-color shift and a soft outer box-shadow glow (or /* allow-input-focus-outline: <reason> */).";

export function checkInputFocusBlocks(
  file: string,
  source: string,
  startLine: number,
  blocks: readonly ParsedStyleBlock[],
): InputFocusViolation[] {
  const lines = source.split("\n");
  const violations: InputFocusViolation[] = [];

  for (const block of blocks) {
    if (block.inForcedColors || block.decls.length === 0) continue;
    const expanded = expandNestedSelectors(block.selectors);
    const inputSelectors = expanded.filter((s) => isInputControlSelector(s));
    if (inputSelectors.length === 0) continue;
    const isFocus = inputSelectors.some((s) => FOCUS_PSEUDO_RE.test(s));

    for (const decl of block.decls) {
      const val = stripImportant(decl.value);
      let code: InputFocusViolationCode | null = null;
      if (decl.prop === "outline-offset" && !isZeroLength(val)) {
        code = "input-focus-outline";
      } else if (isFocus) {
        if (decl.prop === "outline" && !SAFE_OUTLINE_RE.test(val)) {
          code = "input-focus-outline";
        } else if (decl.prop === "outline-width" && !isZeroLength(val)) {
          code = "input-focus-outline";
        } else if (decl.prop === "outline-style" && !/^none$/i.test(val)) {
          code = "input-focus-outline";
        } else if (
          decl.prop === "box-shadow" &&
          !/^none$/i.test(val) &&
          splitTopLevelCommas(val).some((layer) => /\binset\b/i.test(layer))
        ) {
          code = "input-focus-inset-ring";
        }
      }
      if (!code || hasAllowComment(lines, decl.line - startLine + 1, ALLOW_INPUT_FOCUS_RE)) {
        continue;
      }
      violations.push({
        file,
        line: decl.line,
        code,
        declaration: `${decl.prop}: ${decl.value}`,
        message: code === "input-focus-inset-ring" ? INSET_RING_MESSAGE : OUTLINE_MESSAGE,
      });
    }
  }
  return violations;
}

function findTagEnd(source: string, openIndex: number): number {
  let quote: string | null = null;
  let braceDepth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i]!;
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    else if (ch === ">" && braceDepth === 0) return i;
  }
  return -1;
}

function lineOffsetAt(source: string, index: number): number {
  let line = 0;
  for (let i = 0; i < index; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function checkTemplateInputUtilities(
  file: string,
  source: string,
  startLine = 1,
): InputFocusViolation[] {
  const lines = source.split("\n");
  const violations: InputFocusViolation[] = [];
  TEMPLATE_TAG_RE.lastIndex = 0;
  for (let m = TEMPLATE_TAG_RE.exec(source); m; m = TEMPLATE_TAG_RE.exec(source)) {
    const tagEnd = findTagEnd(source, m.index + m[0].length);
    if (tagEnd === -1) break;
    const tag = source.slice(m.index, tagEnd + 1);
    const tagName = m[1] ?? "";
    if (tagName.toLowerCase() === "input" && TAG_NON_TEXT_TYPE_RE.test(tag)) continue;

    const classAttrRe = /(?:^|\s)(?::class|className|class)\s*=\s*/g;
    for (let cm = classAttrRe.exec(tag); cm; cm = classAttrRe.exec(tag)) {
      const valueStart = cm.index + cm[0].length;
      const first = tag[valueStart];
      let attrSlice = "";
      if (first === '"' || first === "'") {
        const end = tag.indexOf(first, valueStart + 1);
        attrSlice = end === -1 ? tag.slice(valueStart) : tag.slice(valueStart, end + 1);
      } else if (first === "{") {
        let depth = 0;
        let end = valueStart;
        for (let i = valueStart; i < tag.length; i += 1) {
          if (tag[i] === "{") depth += 1;
          else if (tag[i] === "}") {
            depth -= 1;
            if (depth === 0) {
              end = i;
              break;
            }
          }
        }
        attrSlice = tag.slice(valueStart, end + 1);
      }
      UTILITY_CLASS_RE.lastIndex = 0;
      for (let um = UTILITY_CLASS_RE.exec(attrSlice); um; um = UTILITY_CLASS_RE.exec(attrSlice)) {
        const relLine = lineOffsetAt(source, m.index + valueStart + um.index) + 1;
        if (hasAllowComment(lines, relLine, ALLOW_INPUT_FOCUS_RE)) continue;
        violations.push({
          file,
          line: startLine + relLine - 1,
          code: "input-focus-utility",
          declaration: um[1]!,
          message:
            "Input/textarea/select controls must not use ring-offset-*, outline-offset-*, or ring-inset utility classes; use border-color shift and a soft outer ring instead.",
        });
      }
    }
    TEMPLATE_TAG_RE.lastIndex = tagEnd + 1;
  }
  return violations;
}
