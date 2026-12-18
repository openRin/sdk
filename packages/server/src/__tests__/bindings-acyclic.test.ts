import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import {
  detectCloudflareBindings,
  resolveAnalyticsEngine,
  resolveR2Bucket,
  writeAnalyticsEnginePoint,
} from "../bindings/index.ts";

function findValueImportCycles(rootDir: string): string[][] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = resolve(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === "__tests__") continue;
        walk(full);
      } else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) {
        files.push(full);
      }
    }
  };
  walk(rootDir);

  const graph = new Map<string, string[]>();
  const importRe = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    const deps: string[] = [];
    for (const match of src.matchAll(importRe)) {
      if (/^(?:import|export)\s+type\s+/.test(match[0])) continue;
      deps.push(resolve(dirname(file), match[1]!));
    }
    graph.set(file, deps);
  }

  const visited = new Set<string>();
  const inStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const dfs = (node: string) => {
    visited.add(node);
    inStack.add(node);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (inStack.has(next)) {
        const idx = stack.indexOf(next);
        cycles.push([...stack.slice(idx), next].map((p) => relative(rootDir, p)));
      } else if (!visited.has(next) && graph.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    inStack.delete(node);
  };

  for (const file of files) {
    if (!visited.has(file)) dfs(file);
  }
  return cycles;
}

describe("@openrin/server module graph", () => {
  test("bindings barrel preserves public exports without circular imports", () => {
    expect(typeof detectCloudflareBindings).toBe("function");
    expect(typeof resolveAnalyticsEngine).toBe("function");
    expect(typeof resolveR2Bucket).toBe("function");
    expect(typeof writeAnalyticsEnginePoint).toBe("function");
    expect(
      writeAnalyticsEnginePoint(undefined, {
        metric: "visit",
        pagePath: "/",
        region: "US",
        ip: "127.0.0.1",
      }),
    ).toBe(false);
  });

  test("packages/server/src has zero circular runtime imports", () => {
    const serverSrc = resolve(import.meta.dir, "..");
    expect(findValueImportCycles(serverSrc)).toEqual([]);
  });
});
