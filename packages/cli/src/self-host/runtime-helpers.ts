import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BUNDLED_MIGRATIONS, type BundledMigration } from "@openrin/db/migrations";

export interface WranglerLikeConfig {
  vars?: Record<string, string>;
  triggers?: { crons?: string[] };
}

export interface WorkerModuleExport {
  fetch?: (
    request: Request,
    env: Record<string, unknown>,
    ctx: ExecutionContext,
  ) => Promise<Response> | Response;
  queue?: (
    batch: MessageBatch<unknown>,
    env: Record<string, unknown>,
    ctx: ExecutionContext,
  ) => Promise<void> | void;
  scheduled?: (
    controller: ScheduledController,
    env: Record<string, unknown>,
    ctx: ExecutionContext,
  ) => Promise<void> | void;
}

export function findFirstExisting(root: string, candidates: readonly string[]): string | null {
  for (const rel of candidates) {
    const abs = resolve(root, rel);
    if (existsSync(abs)) return abs;
  }
  return null;
}

export function readWranglerConfig(root: string): WranglerLikeConfig {
  for (const rel of [".rin/dist/web/server/wrangler.json", "wrangler.jsonc", "wrangler.json"]) {
    const abs = resolve(root, rel);
    if (!existsSync(abs)) continue;
    try {
      const raw = readFileSync(abs, "utf8");
      return (
        abs.endsWith(".jsonc") ? Bun.JSONC.parse(raw) : JSON.parse(raw)
      ) as WranglerLikeConfig;
    } catch {
      // Try next candidate
    }
  }
  return {};
}

export function loadLocalMigrations(root: string): BundledMigration[] {
  const migrationsDir = resolve(root, "migrations");
  if (!existsSync(migrationsDir)) return [];
  const bundledNames = new Set(BUNDLED_MIGRATIONS.map((m) => m.name));
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql") && !bundledNames.has(f))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(migrationsDir, name), "utf8") }));
}

export function createExecutionContext(pendingTasks: Set<Promise<unknown>>): ExecutionContext {
  return {
    waitUntil(promise: Promise<unknown>) {
      const tracked = Promise.resolve(promise).catch((err) => {
        console.error("[openrin start] Background task error:", err);
      });
      pendingTasks.add(tracked);
      void tracked.finally(() => pendingTasks.delete(tracked));
    },
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext;
}
