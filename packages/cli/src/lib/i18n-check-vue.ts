import { tokenizeTs } from "./i18n-check-lexer.ts";
import type { TsToken } from "./i18n-check-tokens.ts";
import type { CallSiteRef, SourceRange } from "./i18n-check-types.ts";

function countLinesBefore(source: string, index: number): number {
  let count = 0;
  for (let i = 0; i < index; i += 1) if (source[i] === "\n") count += 1;
  return count;
}

export type TokenStreamScanner = (
  tokens: readonly TsToken[],
  file: string,
  lineOffset: number,
  excludedRanges: readonly SourceRange[],
  callSites: CallSiteRef[],
  referencedLiterals: Set<string>,
) => void;

export function scanVueFile(
  file: string,
  source: string,
  scanTokens: TokenStreamScanner,
  callSites: CallSiteRef[],
  referencedLiterals: Set<string>,
): void {
  for (const match of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = match[1] ?? "";
    const tagEnd = (match.index ?? 0) + match[0].indexOf(">") + 1;
    scanTokens(
      tokenizeTs(body),
      file,
      countLinesBefore(source, tagEnd),
      [],
      callSites,
      referencedLiterals,
    );
  }

  const tplOpen = source.indexOf("<template");
  const tplClose = source.lastIndexOf("</template>");
  if (tplOpen === -1 || tplClose <= tplOpen) return;
  const contentStart = source.indexOf(">", tplOpen) + 1;
  if (contentStart <= 0 || contentStart > tplClose) return;

  const tpl = source.slice(contentStart, tplClose);
  const lineOffset = countLinesBefore(source, contentStart);
  const callRegex =
    /(?<![A-Za-z0-9_$])(?:\$?t|[A-Za-z_$][A-Za-z0-9_$]*\.t)\s*\(\s*(['"])([^'"\n]+)\1\s*(?:,|\))/g;
  for (const match of tpl.matchAll(callRegex)) {
    const key = match[2];
    if (!key) continue;
    const line = lineOffset + countLinesBefore(tpl, match.index ?? 0) + 1;
    callSites.push({ kind: "ui", key, file, line, source: `t("${key}")` });
    referencedLiterals.add(key);
  }
  for (const match of tpl.matchAll(/(['"])([A-Za-z_][A-Za-z0-9_-]*\.[A-Za-z0-9_.-]+)\1/g)) {
    if (match[2]) referencedLiterals.add(match[2]);
  }
}
