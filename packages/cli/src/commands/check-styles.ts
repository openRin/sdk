import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
  formatStyleGuardReport,
  runStyleGuard,
  type StyleGuardResult,
} from "../lib/style-guard.ts";

export interface CheckStylesCliArgs {
  readonly cwd: string;
  readonly json: boolean;
}

export function parseCheckStylesArgs(
  defaultRoot: string,
  args: readonly string[],
): CheckStylesCliArgs {
  let cwd = defaultRoot;
  let json = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--json") {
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
      throw new Error(`Unknown check-styles option: ${arg}`);
    }
  }

  return { cwd, json };
}

export function checkStylesCommand(
  defaultRoot: string,
  args: readonly string[] = [],
): StyleGuardResult {
  const parsed = parseCheckStylesArgs(defaultRoot, args);
  if (!existsSync(parsed.cwd) || !statSync(parsed.cwd).isDirectory()) {
    throw new Error(`check-styles target directory does not exist: ${parsed.cwd}`);
  }
  const result = runStyleGuard(parsed.cwd);

  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(formatStyleGuardReport(result));
  } else {
    console.error(formatStyleGuardReport(result));
  }

  return result;
}
