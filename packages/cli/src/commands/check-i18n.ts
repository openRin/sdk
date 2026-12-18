import { resolve } from "node:path";
import { formatI18nCheckReport, runI18nCheck } from "../lib/i18n-check.ts";
import type { I18nCheckResult } from "../lib/i18n-check-types.ts";

export interface CheckI18nCliArgs {
  readonly cwd: string;
  readonly sdk: boolean;
  readonly json: boolean;
}

export function parseCheckI18nArgs(defaultRoot: string, args: readonly string[]): CheckI18nCliArgs {
  let cwd = defaultRoot;
  let sdk = false;
  let json = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--sdk") {
      sdk = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--cwd") {
      const next = args[i + 1];
      if (!next) {
        throw new Error("Missing directory value after --cwd");
      }
      cwd = resolve(defaultRoot, next);
      i += 1;
    } else if (arg.startsWith("--cwd=")) {
      const value = arg.slice("--cwd=".length);
      if (!value) {
        throw new Error("Missing directory value after --cwd=");
      }
      cwd = resolve(defaultRoot, value);
    } else {
      throw new Error(`Unknown check-i18n option: ${arg}`);
    }
  }

  return { cwd, sdk, json };
}

export async function checkI18nCommand(
  defaultRoot: string,
  args: readonly string[] = [],
): Promise<I18nCheckResult> {
  const parsed = parseCheckI18nArgs(defaultRoot, args);
  const result = await runI18nCheck(parsed.cwd, { sdk: parsed.sdk });

  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(formatI18nCheckReport(result));
  } else {
    console.error(formatI18nCheckReport(result));
  }

  return result;
}
