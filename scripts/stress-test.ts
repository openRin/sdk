/// <reference types="bun" />
import { createInstrumentedD1 } from "./stress/db.ts";
import { buildMarkdownSummary, writeSummaryFile } from "./stress/report.ts";
import { runAllScenarios } from "./stress/scenarios.ts";
import { seedStressDatabase } from "./stress/seed.ts";

const MAX_TOTAL_MS = 30_000;

function parseSummaryArg(argv: string[]): string | undefined {
  for (const arg of argv) {
    if (arg.startsWith("--summary=")) {
      const val = arg.slice("--summary=".length).trim();
      return val || undefined;
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const suiteStart = performance.now();
  const summaryPath = parseSummaryArg(process.argv.slice(2));

  const ctx = await seedStressDatabase();
  const inst = createInstrumentedD1(ctx.sqlite);
  const results = await runAllScenarios(inst, ctx);
  ctx.sqlite.close();

  const totalMs = performance.now() - suiteStart;
  const markdown = buildMarkdownSummary(results, ctx.seedMs, totalMs);
  process.stdout.write(markdown);

  if (summaryPath) {
    writeSummaryFile(summaryPath, markdown);
  }

  const failed = results.filter((r) => !r.passed);
  if (failed.length > 0) {
    process.exitCode = 1;
    return;
  }
  if (totalMs >= MAX_TOTAL_MS) {
    console.error(`Stress suite exceeded ${MAX_TOTAL_MS}ms budget (${totalMs.toFixed(1)}ms)`);
    process.exitCode = 1;
  }
}

await main();
