import { getCallArgs, type TsToken } from "./i18n-check-lexer.ts";
import {
  extractLocaleMapFromNode,
  extractNamedObjects,
  flattenObjectNode,
  parseObjectLiteral,
} from "./i18n-check-parser.ts";
import type { DuplicatePropertyIssue, SourceRange } from "./i18n-check-types.ts";

export interface InlineRegistrationResult {
  readonly ui: Map<string, Map<string, { value: string; line: number }>>;
  readonly serverErrors: Map<string, Map<string, { value: string; line: number }>>;
  readonly duplicates: DuplicatePropertyIssue[];
  readonly excludedRanges: SourceRange[];
}

function mergeLocaleEntries(
  target: Map<string, Map<string, { value: string; line: number }>>,
  locale: string,
  entries: ReadonlyMap<string, { value: string; line: number }>,
): void {
  let map = target.get(locale);
  if (!map) {
    map = new Map();
    target.set(locale, map);
  }
  for (const [k, v] of entries) {
    if (!map.has(k)) map.set(k, v);
  }
}

export function extractInlineRegistrations(
  tokens: readonly TsToken[],
  file: string,
  locales: ReadonlySet<string>,
): InlineRegistrationResult {
  const ui = new Map<string, Map<string, { value: string; line: number }>>();
  const serverErrors = new Map<string, Map<string, { value: string; line: number }>>();
  const duplicates: DuplicatePropertyIssue[] = [];
  const excludedRanges: SourceRange[] = [];

  const named = extractNamedObjects(tokens, file);
  const usedConsts = new Set<string>();
  let hasDynamicAddMessages = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.kind !== "ident") continue;

    const isAddMessages =
      tok.value === "addMessages" &&
      tokens[i - 1]?.kind === "punct" &&
      tokens[i - 1]!.value === "." &&
      tokens[i + 1]?.kind === "punct" &&
      tokens[i + 1]!.value === "(";
    const isRegisterUi =
      tok.value === "registerTranslations" &&
      tokens[i - 1]?.value !== "function" &&
      tokens[i + 1]?.kind === "punct" &&
      tokens[i + 1]!.value === "(";
    const isRegisterErr =
      tok.value === "registerServerErrors" &&
      tokens[i - 1]?.value !== "function" &&
      tokens[i + 1]?.kind === "punct" &&
      tokens[i + 1]!.value === "(";

    if (!isAddMessages && !isRegisterUi && !isRegisterErr) continue;

    const { args, closeParenIdx } = getCallArgs(tokens, i + 1);
    if (args.length < 2) continue;

    const localeTok = tokens[args[0]!];
    const msgIdx = args[1]!;
    const msgTok = tokens[msgIdx];
    const target = isRegisterErr ? serverErrors : ui;

    if (localeTok?.kind === "string" && locales.has(localeTok.value)) {
      if (msgTok?.kind === "punct" && msgTok.value === "{") {
        const parsed = parseObjectLiteral(tokens, msgIdx, file, "", duplicates);
        mergeLocaleEntries(target, localeTok.value, flattenObjectNode(parsed.node, named.objects));
        excludedRanges.push({
          start: tokens[parsed.node.startToken]!.start,
          end: tokens[parsed.node.endToken]!.end,
        });
      } else if (msgTok?.kind === "ident") {
        const refNode = named.objects.get(msgTok.value);
        if (refNode) {
          mergeLocaleEntries(target, localeTok.value, flattenObjectNode(refNode, named.objects));
          usedConsts.add(msgTok.value);
        }
      }
      i = closeParenIdx;
      continue;
    }

    if (isAddMessages) hasDynamicAddMessages = true;
  }

  // Handle `for (const [locale, messages] of Object.entries(CONST)) { admin.addMessages(locale, messages) }`
  if (hasDynamicAddMessages) {
    for (let i = 0; i < tokens.length; i += 1) {
      if (
        tokens[i]?.kind === "ident" &&
        tokens[i]!.value === "Object" &&
        tokens[i + 1]?.value === "." &&
        tokens[i + 2]?.kind === "ident" &&
        tokens[i + 2]!.value === "entries" &&
        tokens[i + 3]?.value === "(" &&
        tokens[i + 4]?.kind === "ident"
      ) {
        const constName = tokens[i + 4]!.value;
        const node = named.objects.get(constName);
        if (!node) continue;
        const localeMap = extractLocaleMapFromNode(node, named.objects, locales);
        if (localeMap) {
          usedConsts.add(constName);
          for (const [loc, entries] of localeMap) mergeLocaleEntries(ui, loc, entries);
        }
      }
    }
  }

  if (usedConsts.size > 0) {
    for (const name of usedConsts) {
      const range = named.objectRanges.get(name);
      if (range) excludedRanges.push(range);
    }
    duplicates.push(...named.duplicates);
  }

  return { ui, serverErrors, duplicates, excludedRanges };
}
