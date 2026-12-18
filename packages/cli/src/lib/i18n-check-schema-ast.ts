import { getCallArgs, skipBalanced, type TsToken } from "./i18n-check-lexer.ts";

export type SchemaValue =
  | { readonly kind: "string"; readonly value: string; readonly line: number }
  | { readonly kind: "boolean"; readonly value: boolean; readonly line: number }
  | {
      readonly kind: "object";
      readonly props: ReadonlyMap<string, SchemaValue>;
      readonly line: number;
    }
  | { readonly kind: "array"; readonly items: readonly SchemaValue[]; readonly line: number }
  | { readonly kind: "ref"; readonly name: string; readonly line: number }
  | { readonly kind: "other"; readonly line: number };

export type SchemaTargetKind =
  | "theme-settings"
  | "theme-meta"
  | "plugin-config"
  | "admin-resource"
  | "notification-event"
  | "notification-provider";

export interface SchemaTarget {
  readonly kind: SchemaTargetKind;
  readonly value: SchemaValue;
  readonly line: number;
}

export interface FileSchemaExtraction {
  readonly namedValues: ReadonlyMap<string, SchemaValue>;
  readonly targets: readonly SchemaTarget[];
}

const TYPE_KIND_MAP: Readonly<Record<string, SchemaTargetKind>> = {
  ThemeSettingsSchema: "theme-settings",
  StrictThemeSettingsSchema: "theme-settings",
  ThemeMetadata: "theme-meta",
  PluginConfigSchema: "plugin-config",
  StrictPluginConfigSchema: "plugin-config",
  PluginConfigField: "plugin-config",
  AdminResourceSpec: "admin-resource",
  StrictAdminResourceSpec: "admin-resource",
  NotificationEventDefinition: "notification-event",
  NotificationProviderDefinition: "notification-provider",
};
const RESOURCE_RECEIVERS = new Set(["resources", "resourceRuntime", "resourceService"]);
const DELIMITERS = new Set([",", "}", "]", ")", ";"]);

function skipUntilDelimiter(tokens: readonly TsToken[], startIdx: number): number {
  let i = startIdx;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind === "punct") {
      if (DELIMITERS.has(tok.value)) return i;
      if (tok.value === "{" || tok.value === "(" || tok.value === "[") {
        i = skipBalanced(tokens, i);
        continue;
      }
    }
    i += 1;
  }
  return i;
}

function skipTypeAssertions(tokens: readonly TsToken[], startIdx: number): number {
  let i = startIdx;
  while (
    tokens[i]?.kind === "ident" &&
    (tokens[i]!.value === "as" || tokens[i]!.value === "satisfies")
  ) {
    i += 1;
    let angle = 0;
    while (i < tokens.length) {
      const t = tokens[i]!;
      if (t.kind === "punct") {
        if (angle === 0 && DELIMITERS.has(t.value)) break;
        if (t.value === "<") angle += 1;
        else if (t.value === ">") angle = Math.max(0, angle - 1);
        else if (t.value === "{" || t.value === "(" || t.value === "[") {
          i = skipBalanced(tokens, i);
          continue;
        }
      } else if (
        angle === 0 &&
        t.kind === "ident" &&
        (t.value === "as" || t.value === "satisfies")
      ) {
        break;
      }
      i += 1;
    }
  }
  return i;
}

function skipMethodBody(tokens: readonly TsToken[], openParenIdx: number): number {
  let i = skipBalanced(tokens, openParenIdx);
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (t.kind === "punct" && t.value === "{") return skipBalanced(tokens, i);
    if (t.kind === "punct" && (t.value === "," || t.value === "}")) return i;
    i += 1;
  }
  return i;
}

function parseObjectValue(
  tokens: readonly TsToken[],
  startIdx: number,
): { value: SchemaValue; nextIdx: number } {
  const openTok = tokens[startIdx]!;
  const props = new Map<string, SchemaValue>();
  let i = startIdx + 1;

  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind === "punct" && tok.value === "}") {
      return { value: { kind: "object", props, line: openTok.line }, nextIdx: i + 1 };
    }
    if (tok.kind === "punct" && tok.value === ",") {
      i += 1;
      continue;
    }
    if (tok.kind === "punct" && (tok.value === "..." || tok.value === "[")) {
      if (tok.value === "[") {
        i = skipBalanced(tokens, i);
        if (tokens[i]?.value === ":") i = skipUntilDelimiter(tokens, i + 1);
      } else {
        i = skipUntilDelimiter(tokens, i + 1);
      }
      if (tokens[i]?.value === ",") i += 1;
      continue;
    }
    if (
      tok.kind === "ident" &&
      tok.value === "async" &&
      tokens[i + 1]?.kind === "ident" &&
      tokens[i + 2]?.value === "("
    ) {
      i = skipMethodBody(tokens, i + 2);
      if (tokens[i]?.value === ",") i += 1;
      continue;
    }
    if ((tok.kind === "ident" || tok.kind === "string") && tokens[i + 1]?.kind === "punct") {
      const nextPunct = tokens[i + 1]!.value;
      if (nextPunct === "(") {
        i = skipMethodBody(tokens, i + 1);
        if (tokens[i]?.value === ",") i += 1;
        continue;
      }
      if (nextPunct === ":") {
        const parsed = parseSchemaValue(tokens, i + 2);
        props.set(tok.value, parsed.value);
        i = parsed.nextIdx;
        if (tokens[i]?.value === ",") i += 1;
        continue;
      }
      if (nextPunct === "," || nextPunct === "}") {
        props.set(tok.value, { kind: "ref", name: tok.value, line: tok.line });
        i += nextPunct === "," ? 2 : 1;
        continue;
      }
    }
    i = skipUntilDelimiter(tokens, i + 1);
    if (tokens[i]?.value === ",") i += 1;
  }
  return { value: { kind: "object", props, line: openTok.line }, nextIdx: tokens.length };
}

function parseArrayValue(
  tokens: readonly TsToken[],
  startIdx: number,
): { value: SchemaValue; nextIdx: number } {
  const openTok = tokens[startIdx]!;
  const items: SchemaValue[] = [];
  let i = startIdx + 1;

  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind === "punct" && tok.value === "]") {
      return { value: { kind: "array", items, line: openTok.line }, nextIdx: i + 1 };
    }
    if (tok.kind === "punct" && tok.value === ",") {
      i += 1;
      continue;
    }
    if (tok.kind === "punct" && tok.value === "...") {
      i = skipUntilDelimiter(tokens, i + 1);
      if (tokens[i]?.value === ",") i += 1;
      continue;
    }
    const parsed = parseSchemaValue(tokens, i);
    items.push(parsed.value);
    i = parsed.nextIdx;
    if (tokens[i]?.value === ",") i += 1;
  }
  return { value: { kind: "array", items, line: openTok.line }, nextIdx: tokens.length };
}

export function parseSchemaValue(
  tokens: readonly TsToken[],
  startIdx: number,
): { value: SchemaValue; nextIdx: number } {
  const tok = tokens[startIdx];
  if (!tok) return { value: { kind: "other", line: 1 }, nextIdx: startIdx };

  if (tok.kind === "punct" && tok.value === "(") {
    const inner = parseSchemaValue(tokens, startIdx + 1);
    if (tokens[inner.nextIdx]?.kind === "punct" && tokens[inner.nextIdx]!.value === ")") {
      return { value: inner.value, nextIdx: skipTypeAssertions(tokens, inner.nextIdx + 1) };
    }
    return { value: { kind: "other", line: tok.line }, nextIdx: skipBalanced(tokens, startIdx) };
  }
  if (tok.kind === "punct" && (tok.value === "{" || tok.value === "[")) {
    const res =
      tok.value === "{" ? parseObjectValue(tokens, startIdx) : parseArrayValue(tokens, startIdx);
    return { value: res.value, nextIdx: skipTypeAssertions(tokens, res.nextIdx) };
  }
  if (tok.kind === "string") {
    let str = tok.value;
    let i = startIdx + 1;
    while (
      tokens[i]?.kind === "punct" &&
      tokens[i]!.value === "+" &&
      tokens[i + 1]?.kind === "string"
    ) {
      str += tokens[i + 1]!.value;
      i += 2;
    }
    const after = skipTypeAssertions(tokens, i);
    if (
      !tokens[after] ||
      (tokens[after]!.kind === "punct" && DELIMITERS.has(tokens[after]!.value))
    ) {
      return { value: { kind: "string", value: str, line: tok.line }, nextIdx: after };
    }
  }
  if (tok.kind === "ident") {
    const after = skipTypeAssertions(tokens, startIdx + 1);
    if (
      !tokens[after] ||
      (tokens[after]!.kind === "punct" && DELIMITERS.has(tokens[after]!.value))
    ) {
      if (tok.value === "true" || tok.value === "false") {
        return {
          value: { kind: "boolean", value: tok.value === "true", line: tok.line },
          nextIdx: after,
        };
      }
      return { value: { kind: "ref", name: tok.value, line: tok.line }, nextIdx: after };
    }
  }
  return {
    value: { kind: "other", line: tok.line },
    nextIdx: skipUntilDelimiter(tokens, startIdx),
  };
}

function detectTypeKind(
  tokens: readonly TsToken[],
  start: number,
  end: number,
): SchemaTargetKind | null {
  for (let i = start; i < end; i += 1) {
    const t = tokens[i]!;
    if (t.kind === "ident" && TYPE_KIND_MAP[t.value]) return TYPE_KIND_MAP[t.value]!;
  }
  return null;
}

function getCallOpenParen(tokens: readonly TsToken[], idx: number): number {
  if (tokens[idx + 1]?.kind === "punct" && tokens[idx + 1]!.value === "(") return idx + 1;
  if (tokens[idx + 1]?.value === "?." && tokens[idx + 2]?.value === "(") return idx + 2;
  return -1;
}

function scanTopLevelTypeEnd(tokens: readonly TsToken[], startIdx: number): number {
  let j = startIdx;
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  while (j < tokens.length) {
    const t = tokens[j]!;
    if (t.kind === "punct") {
      if (t.value === "=" && angle === 0 && paren === 0 && bracket === 0 && brace === 0) break;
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
  return j;
}

export function extractFileSchemaTargets(
  tokens: readonly TsToken[],
  options?: { readonly defaultExportAsPluginConfig?: boolean },
): FileSchemaExtraction {
  const namedValues = new Map<string, SchemaValue>();
  const targets: SchemaTarget[] = [];
  let braceDepth = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.kind === "punct") {
      if (tok.value === "{") braceDepth += 1;
      else if (tok.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (braceDepth !== 0 || tok.kind !== "ident") continue;

    if (tok.value === "const" || tok.value === "let" || tok.value === "var") {
      const nameTok = tokens[i + 1];
      if (nameTok?.kind !== "ident") continue;
      let j = i + 2;
      let typeKind: SchemaTargetKind | null = null;
      if (tokens[j]?.value === ":") {
        const typeStart = j + 1;
        j = scanTopLevelTypeEnd(tokens, typeStart);
        typeKind = detectTypeKind(tokens, typeStart, j);
      }
      const valTok = tokens[j]?.value === "=" ? tokens[j + 1] : undefined;
      if (valTok?.kind === "punct" && (valTok.value === "{" || valTok.value === "[")) {
        const raw =
          valTok.value === "{" ? parseObjectValue(tokens, j + 1) : parseArrayValue(tokens, j + 1);
        const after = skipTypeAssertions(tokens, raw.nextIdx);
        typeKind ??= detectTypeKind(tokens, raw.nextIdx, after);
        namedValues.set(nameTok.value, raw.value);
        if (typeKind) targets.push({ kind: typeKind, value: raw.value, line: raw.value.line });
        i = after - 1;
      }
      continue;
    }

    if (
      tok.value === "export" &&
      tokens[i + 1]?.kind === "ident" &&
      tokens[i + 1]!.value === "default"
    ) {
      const valTok = tokens[i + 2];
      if (valTok?.kind === "punct" && (valTok.value === "{" || valTok.value === "[")) {
        const raw =
          valTok.value === "{" ? parseObjectValue(tokens, i + 2) : parseArrayValue(tokens, i + 2);
        const after = skipTypeAssertions(tokens, raw.nextIdx);
        const typeKind =
          detectTypeKind(tokens, raw.nextIdx, after) ??
          (options?.defaultExportAsPluginConfig && valTok.value === "[" ? "plugin-config" : null);
        if (typeKind) targets.push({ kind: typeKind, value: raw.value, line: raw.value.line });
        i = after - 1;
      } else if (options?.defaultExportAsPluginConfig && valTok?.kind === "ident") {
        targets.push({
          kind: "plugin-config",
          value: { kind: "ref", name: valTok.value, line: valTok.line },
          line: valTok.line,
        });
      }
    }
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.kind !== "ident") continue;

    if (
      (tok.value === "settingsSchema" || tok.value === "configSchema") &&
      tokens[i + 1]?.value === ":" &&
      tokens[i + 2]?.value === "["
    ) {
      const parsed = parseArrayValue(tokens, i + 2);
      targets.push({
        kind: tok.value === "settingsSchema" ? "theme-settings" : "plugin-config",
        value: parsed.value,
        line: parsed.value.line,
      });
      continue;
    }

    const openParen = getCallOpenParen(tokens, i);
    if (openParen === -1 || tokens[i - 1]?.value === "function") continue;
    const { args, closeParenIdx } = getCallArgs(tokens, openParen);
    if (tokens[closeParenIdx + 1]?.value === "{") continue;

    const prev = tokens[i - 1];
    if (tok.value === "defineThemeSettingsSchema" && args.length >= 1) {
      const arg = parseSchemaValue(tokens, args[0]!).value;
      targets.push({ kind: "theme-settings", value: arg, line: arg.line });
    } else if (tok.value === "definePluginConfigSchema" && args.length >= 1) {
      const arg = parseSchemaValue(tokens, args[0]!).value;
      targets.push({ kind: "plugin-config", value: arg, line: arg.line });
    } else if (tok.value === "defineAdminResource" && args.length >= 1) {
      const arg = parseSchemaValue(tokens, args[0]!).value;
      targets.push({ kind: "admin-resource", value: arg, line: arg.line });
    } else if (tok.value === "defineServerPlugin" && args.length >= 1) {
      const arg = parseSchemaValue(tokens, args[0]!).value;
      const cfg = arg.kind === "object" ? arg.props.get("configSchema") : undefined;
      if (cfg) targets.push({ kind: "plugin-config", value: cfg, line: cfg.line });
    } else if (
      tok.value === "register" &&
      (prev?.value === "." || prev?.value === "?.") &&
      tokens[i - 2]?.kind === "ident" &&
      RESOURCE_RECEIVERS.has(tokens[i - 2]!.value) &&
      args.length >= 2
    ) {
      const arg = parseSchemaValue(tokens, args[1]!).value;
      targets.push({ kind: "admin-resource", value: arg, line: arg.line });
    } else if (
      (tok.value === "registerEvent" || tok.value === "registerProvider") &&
      (prev?.value === "." || prev?.value === "?.") &&
      args.length >= 1
    ) {
      const arg = parseSchemaValue(tokens, args[0]!).value;
      targets.push({
        kind: tok.value === "registerEvent" ? "notification-event" : "notification-provider",
        value: arg,
        line: arg.line,
      });
    }
  }

  return { namedValues, targets };
}
