export type TokenKind = "ident" | "string" | "template" | "number" | "punct";

export interface TemplateExprSlice {
  readonly source: string;
  readonly line: number;
}

export interface TsToken {
  readonly kind: TokenKind;
  readonly value: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
  readonly exprs?: readonly TemplateExprSlice[];
}

export function skipBalanced(tokens: readonly TsToken[], startIdx: number): number {
  const open = tokens[startIdx]?.value;
  const close = open === "{" ? "}" : open === "(" ? ")" : open === "[" ? "]" : null;
  if (!close) return startIdx + 1;
  let depth = 1;
  let i = startIdx + 1;
  while (i < tokens.length && depth > 0) {
    if (tokens[i]!.kind === "punct") {
      if (tokens[i]!.value === open) depth += 1;
      else if (tokens[i]!.value === close) depth -= 1;
    }
    i += 1;
  }
  return i;
}

export function getCallArgs(
  tokens: readonly TsToken[],
  openParenIdx: number,
): { args: number[]; closeParenIdx: number } {
  const args: number[] = [];
  let i = openParenIdx + 1;
  if (tokens[i]?.kind === "punct" && tokens[i]!.value === ")") return { args, closeParenIdx: i };
  args.push(i);
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind === "punct") {
      if (tok.value === ")") return { args, closeParenIdx: i };
      if (tok.value === ",") {
        if (tokens[i + 1] && !(tokens[i + 1]!.kind === "punct" && tokens[i + 1]!.value === ")")) {
          args.push(i + 1);
        }
        i += 1;
        continue;
      }
      if (tok.value === "(" || tok.value === "{" || tok.value === "[") {
        i = skipBalanced(tokens, i);
        continue;
      }
    }
    i += 1;
  }
  return { args, closeParenIdx: tokens.length - 1 };
}
