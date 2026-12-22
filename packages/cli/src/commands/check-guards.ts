import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { type CodeGuardResult, formatCodeGuardReport, runCodeGuard } from "../lib/code-guard.ts";

export interface CheckGuardsCliArgs {
  readonly cwd: string;
  readonly json: boolean;
}

export function parseCheckGuardsArgs(
  defaultRoot: string,
  args: readonly string[],
): CheckGuardsCliArgs {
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
      throw new Error(`Unknown check-guards option: ${arg}`);
    }
  }

  return { cwd, json };
}

export function checkGuardsCommand(
  defaultRoot: string,
  args: readonly string[] = [],
): CodeGuardResult {
  const parsed = parseCheckGuardsArgs(defaultRoot, args);
  if (!existsSync(parsed.cwd) || !statSync(parsed.cwd).isDirectory()) {
    throw new Error(`check-guards target directory does not exist: ${parsed.cwd}`);
  }
  const result = runCodeGuard(parsed.cwd);

  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(formatCodeGuardReport(result));
  } else {
    console.error(formatCodeGuardReport(result));
  }

  return result;
}
