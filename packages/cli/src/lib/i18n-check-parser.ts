import { skipBalanced, type TsToken } from "./i18n-check-lexer.ts";
import type {
  DuplicatePropertyIssue,
  ParsedObjectEntry,
  ParsedObjectNode,
  SourceRange,
} from "./i18n-check-types.ts";

function skipValueUntilCommaOrClose(tokens: readonly TsToken[], startIdx: number): number {
  let i = startIdx;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind === "punct") {
      if (tok.value === "," || tok.value === "}") return i;
      if (tok.value === "{" || tok.value === "(" || tok.value === "[") {
        i = skipBalanced(tokens, i);
        continue;
      }
    }
    i += 1;
  }
  return i;
}

function readStaticStringExpr(
  tokens: readonly TsToken[],
  startIdx: number,
): { value: string; nextIdx: number } | null {
  let i = startIdx;
  if (tokens[i]?.kind === "punct" && tokens[i]!.value === "(") {
    const inner = readStaticStringExpr(tokens, i + 1);
    if (inner && tokens[inner.nextIdx]?.kind === "punct" && tokens[inner.nextIdx]!.value === ")") {
      return { value: inner.value, nextIdx: inner.nextIdx + 1 };
    }
    return null;
  }
  if (tokens[i]?.kind !== "string") return null;
  let value = tokens[i]!.value;
  i += 1;
  while (tokens[i]?.kind === "punct" && tokens[i]!.value === "+") {
    const next = tokens[i + 1];
    if (next?.kind !== "string") return null;
    value += next.value;
    i += 2;
  }
  if (tokens[i]?.kind === "ident" && tokens[i]!.value === "as") {
    i = skipValueUntilCommaOrClose(tokens, i);
  }
  const trailing = tokens[i];
  if (
    trailing &&
    trailing.kind === "punct" &&
    (trailing.value === "," || trailing.value === "}" || trailing.value === ")")
  ) {
    return { value, nextIdx: i };
  }
  return null;
}

export function parseObjectLiteral(
  tokens: readonly TsToken[],
  startIdx: number,
  file: string,
  prefix: string,
  duplicates: DuplicatePropertyIssue[],
): { node: ParsedObjectNode; nextIdx: number } {
  const entries: ParsedObjectEntry[] = [];
  const seenKeys = new Map<string, number>();
  let i = startIdx + 1;

  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind === "punct" && tok.value === "}") {
      return { node: { startToken: startIdx, endToken: i, entries }, nextIdx: i + 1 };
    }
    if (tok.kind === "punct" && tok.value === ",") {
      i += 1;
      continue;
    }
    if (tok.kind === "punct" && tok.value === "...") {
      i = skipValueUntilCommaOrClose(tokens, i + 1);
      if (tokens[i]?.value === ",") i += 1;
      continue;
    }
    if (tok.kind === "punct" && tok.value === "[") {
      i = skipBalanced(tokens, i);
      if (tokens[i]?.value === ":") i = skipValueUntilCommaOrClose(tokens, i + 1);
      if (tokens[i]?.value === ",") i += 1;
      continue;
    }

    if ((tok.kind === "ident" || tok.kind === "string") && tokens[i + 1]?.kind === "punct") {
      const nextPunct = tokens[i + 1]!.value;
      const keyName = tok.value;
      const fullPath = prefix ? `${prefix}.${keyName}` : keyName;

      if (nextPunct === ":") {
        const firstLine = seenKeys.get(keyName);
        if (firstLine !== undefined) {
          duplicates.push({ file, line: tok.line, firstLine, path: fullPath });
        } else {
          seenKeys.set(keyName, tok.line);
        }

        const valIdx = i + 2;
        const valTok = tokens[valIdx];
        if (valTok?.kind === "punct" && valTok.value === "{") {
          const nested = parseObjectLiteral(tokens, valIdx, file, fullPath, duplicates);
          entries.push({ key: keyName, line: tok.line, kind: "object", object: nested.node });
          i = skipValueUntilCommaOrClose(tokens, nested.nextIdx);
        } else {
          const strVal = readStaticStringExpr(tokens, valIdx);
          if (strVal) {
            entries.push({ key: keyName, line: tok.line, kind: "string", value: strVal.value });
            i = strVal.nextIdx;
          } else if (
            valTok?.kind === "ident" &&
            (tokens[valIdx + 1]?.value === "," || tokens[valIdx + 1]?.value === "}")
          ) {
            entries.push({ key: keyName, line: tok.line, kind: "ref", ref: valTok.value });
            i = valIdx + 1;
          } else {
            i = skipValueUntilCommaOrClose(tokens, valIdx);
          }
        }
        if (tokens[i]?.value === ",") i += 1;
        continue;
      }

      if (nextPunct === "," || nextPunct === "}") {
        const firstLine = seenKeys.get(keyName);
        if (firstLine !== undefined) {
          duplicates.push({ file, line: tok.line, firstLine, path: fullPath });
        } else {
          seenKeys.set(keyName, tok.line);
        }
        entries.push({ key: keyName, line: tok.line, kind: "ref", ref: keyName });
        i += nextPunct === "," ? 2 : 1;
        continue;
      }
    }

    i = skipValueUntilCommaOrClose(tokens, i + 1);
    if (tokens[i]?.value === ",") i += 1;
  }

  return {
    node: { startToken: startIdx, endToken: tokens.length - 1, entries },
    nextIdx: tokens.length,
  };
}

export function flattenObjectNode(
  node: ParsedObjectNode,
  namedObjects?: ReadonlyMap<string, ParsedObjectNode>,
  prefix = "",
  out = new Map<string, { value: string; line: number }>(),
): Map<string, { value: string; line: number }> {
  for (const entry of node.entries) {
    const fullKey = prefix ? `${prefix}.${entry.key}` : entry.key;
    if (entry.kind === "string" && entry.value !== undefined) {
      if (!out.has(fullKey)) out.set(fullKey, { value: entry.value, line: entry.line });
    } else if (entry.kind === "object" && entry.object) {
      flattenObjectNode(entry.object, namedObjects, fullKey, out);
    } else if (entry.kind === "ref" && entry.ref && namedObjects) {
      const target = namedObjects.get(entry.ref);
      if (target) flattenObjectNode(target, namedObjects, fullKey, out);
    }
  }
  return out;
}

export function extractNamedObjects(
  tokens: readonly TsToken[],
  file: string,
): {
  objects: Map<string, ParsedObjectNode>;
  duplicates: DuplicatePropertyIssue[];
  objectRanges: Map<string, SourceRange>;
} {
  const objects = new Map<string, ParsedObjectNode>();
  const objectRanges = new Map<string, SourceRange>();
  const duplicates: DuplicatePropertyIssue[] = [];
  let braceDepth = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.kind === "punct") {
      if (tok.value === "{") braceDepth += 1;
      else if (tok.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }

    if (
      braceDepth === 0 &&
      tok.kind === "ident" &&
      (tok.value === "const" || tok.value === "let" || tok.value === "var")
    ) {
      const nameTok = tokens[i + 1];
      if (nameTok?.kind !== "ident") continue;
      let j = i + 2;
      if (tokens[j]?.kind === "punct" && tokens[j]!.value === ":") {
        let angle = 0;
        let paren = 0;
        let bracket = 0;
        let brace = 0;
        j += 1;
        while (j < tokens.length) {
          const t = tokens[j]!;
          if (t.kind === "punct") {
            if (t.value === "=" && angle === 0 && paren === 0 && bracket === 0 && brace === 0) {
              break;
            }
            if (t.value === "<") angle += 1;
            else if (t.value === ">") angle = Math.max(0, angle - 1);
            else if (t.value === "(") paren += 1;
            else if (t.value === ")") paren = Math.max(0, paren - 1);
            else if (t.value === "[") bracket += 1;
            else if (t.value === "]") bracket = Math.max(0, bracket - 1);
            else if (t.value === "{") brace += 1;
            else if (t.value === "}") brace = Math.max(0, brace - 1);
            else if (t.value === ";" && brace === 0) break;
          }
          j += 1;
        }
      }
      if (tokens[j]?.kind === "punct" && tokens[j]!.value === "=") {
        const valIdx = j + 1;
        if (tokens[valIdx]?.kind === "punct" && tokens[valIdx]!.value === "{") {
          const parsed = parseObjectLiteral(tokens, valIdx, file, "", duplicates);
          objects.set(nameTok.value, parsed.node);
          objectRanges.set(nameTok.value, {
            start: tokens[parsed.node.startToken]!.start,
            end: tokens[parsed.node.endToken]!.end,
          });
          i = parsed.nextIdx - 1;
        }
      }
      continue;
    }

    if (
      braceDepth === 0 &&
      tok.kind === "ident" &&
      tok.value === "export" &&
      tokens[i + 1]?.kind === "ident" &&
      tokens[i + 1]!.value === "default" &&
      tokens[i + 2]?.kind === "punct" &&
      tokens[i + 2]!.value === "{"
    ) {
      const parsed = parseObjectLiteral(tokens, i + 2, file, "", duplicates);
      objects.set("default", parsed.node);
      objectRanges.set("default", {
        start: tokens[parsed.node.startToken]!.start,
        end: tokens[parsed.node.endToken]!.end,
      });
      i = parsed.nextIdx - 1;
    }
  }

  return { objects, duplicates, objectRanges };
}

export function extractLocaleMapFromNode(
  node: ParsedObjectNode,
  namedObjects: ReadonlyMap<string, ParsedObjectNode>,
  locales: ReadonlySet<string>,
): Map<string, Map<string, { value: string; line: number }>> | null {
  const result = new Map<string, Map<string, { value: string; line: number }>>();
  let matchedLocales = 0;

  for (const entry of node.entries) {
    if (!locales.has(entry.key)) return null;
    if (entry.kind === "object" && entry.object) {
      result.set(entry.key, flattenObjectNode(entry.object, namedObjects));
      matchedLocales += 1;
    } else if (entry.kind === "ref" && entry.ref) {
      const target = namedObjects.get(entry.ref);
      if (!target) return null;
      result.set(entry.key, flattenObjectNode(target, namedObjects));
      matchedLocales += 1;
    } else {
      return null;
    }
  }

  return matchedLocales > 0 ? result : null;
}
