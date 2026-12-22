import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { applyPendingMigrations } from "@openrin/db/migrations";
import { parseWorkerCronsEnv } from "../cloudflare/deploy-cf-helpers.ts";
import { startCronScheduler } from "../self-host/cron-scheduler.ts";
import { createLocalAssetsFetcher } from "../self-host/local-assets.ts";
import { createLocalTaskQueue } from "../self-host/local-queue.ts";
import { createLocalR2Bucket } from "../self-host/local-r2.ts";
import {
  createExecutionContext,
  findFirstExisting,
  loadLocalMigrations,
  readWranglerConfig,
  type WorkerModuleExport,
} from "../self-host/runtime-helpers.ts";
import { createSqliteD1Database } from "../self-host/sqlite-d1.ts";

export interface StartAppOptions {
  readonly port?: number;
  readonly host?: string;
  readonly dataDir?: string;
  readonly build?: boolean;
  readonly workerModulePath?: string;
  readonly assetsDir?: string;
  readonly crons?: readonly string[];
  readonly skipMigrations?: boolean;
  readonly silent?: boolean;
  readonly installSignalHandlers?: boolean;
}

export interface SelfHostedServerHandle {
  readonly port: number;
  readonly hostname: string;
  readonly url: string;
  readonly dataDir: string;
  readonly dbPath: string;
  readonly bindings: readonly string[];
  stop(): Promise<void>;
}

export function parseStartArgs(args: readonly string[]): StartAppOptions {
  let port: number | undefined;
  let host: string | undefined;
  let dataDir: string | undefined;
  let build = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--build") build = true;
    else if (arg === "--port" && args[i + 1]) port = Number.parseInt(args[++i]!, 10);
    else if (arg.startsWith("--port=")) port = Number.parseInt(arg.slice("--port=".length), 10);
    else if (arg === "--host" && args[i + 1]) host = args[++i]!;
    else if (arg.startsWith("--host=")) host = arg.slice("--host=".length);
    else if (arg === "--data-dir" && args[i + 1]) dataDir = args[++i]!;
    else if (arg.startsWith("--data-dir=")) dataDir = arg.slice("--data-dir=".length);
  }

  return {
    ...(port !== undefined && Number.isFinite(port) ? { port } : {}),
    ...(host ? { host } : {}),
    ...(dataDir ? { dataDir } : {}),
    build,
  };
}

const WORKER_CANDIDATES = [
  ".rin/dist/web/server/index.js",
  ".rin/dist/worker.js",
  "dist/worker.js",
];
const ASSETS_CANDIDATES = [".rin/dist/web/client", "dist/client"];

async function settleWithTimeout(
  tasks: readonly Promise<unknown>[],
  timeoutMs: number,
): Promise<void> {
  if (tasks.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      Promise.allSettled(tasks),
      new Promise<void>((resolvePromise) => {
        timer = setTimeout(resolvePromise, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function startSelfHostedServer(
  root = process.cwd(),
  options: StartAppOptions = {},
): Promise<SelfHostedServerHandle> {
  let workerPath = options.workerModulePath
    ? resolve(root, options.workerModulePath)
    : findFirstExisting(root, WORKER_CANDIDATES);
  if (options.build || !workerPath) {
    if (!options.silent) console.log("[openrin] Building application before start...");
    const { buildApp } = await import("./build.ts");
    await buildApp(root);
    workerPath = options.workerModulePath
      ? resolve(root, options.workerModulePath)
      : findFirstExisting(root, WORKER_CANDIDATES);
  }
  if (!workerPath || !existsSync(workerPath)) {
    throw new Error(
      `Could not find built Worker entrypoint under ${root}. Run "openrin build" first or pass --build.`,
    );
  }

  const resolvedDataDir = resolve(
    root,
    options.dataDir ?? process.env.RIN_DATA_DIR ?? process.env.DATA_DIR ?? "./data",
  );
  mkdirSync(resolvedDataDir, { recursive: true });
  const dbPath = join(resolvedDataDir, "rin.sqlite");
  const sqliteD1 = createSqliteD1Database(dbPath);

  let cronHandle: { stop(): void } = { stop() {} };
  let taskQueue: ReturnType<typeof createLocalTaskQueue<unknown>> | null = null;

  try {
    const workerMod = (await import(pathToFileURL(workerPath).href)) as {
      default?: WorkerModuleExport;
    } & WorkerModuleExport;
    const worker: WorkerModuleExport = workerMod.default ?? workerMod;
    if (typeof worker.fetch !== "function") {
      throw new Error(`Worker module "${workerPath}" does not export a default fetch() handler.`);
    }

    const wranglerCfg = readWranglerConfig(root);
    const resolvedAssetsDir = options.assetsDir
      ? resolve(root, options.assetsDir)
      : findFirstExisting(root, ASSETS_CANDIDATES);
    const pendingTasks = new Set<Promise<unknown>>();
    const env: Record<string, unknown> = {
      ...(wranglerCfg.vars ?? {}),
      ...process.env,
      DB: sqliteD1,
    };
    const enabledBindings: string[] = ["DB (sqlite)", "TASK_QUEUE (local)"];

    if (resolvedAssetsDir && existsSync(resolvedAssetsDir)) {
      env.ASSETS = createLocalAssetsFetcher(resolvedAssetsDir);
      enabledBindings.push("ASSETS (local)");
    }

    taskQueue = createLocalTaskQueue<unknown>(async (batch) => {
      if (typeof worker.queue === "function") {
        await worker.queue(batch, env, createExecutionContext(pendingTasks));
      } else {
        batch.ackAll();
      }
    });
    env.TASK_QUEUE = taskQueue;

    if (process.env.LOCAL_BUCKET !== "false") {
      env.BUCKET = createLocalR2Bucket(join(resolvedDataDir, "bucket"));
      enabledBindings.push("BUCKET (local-r2)");
    }
    if (process.env.LOCAL_SITE_BUCKET === "1" || process.env.LOCAL_SITE_BUCKET === "true") {
      env.SITE_BUCKET = createLocalR2Bucket(join(resolvedDataDir, "site-bucket"));
      enabledBindings.push("SITE_BUCKET (local-r2)");
    }

    if (!options.skipMigrations) {
      const migResult = await applyPendingMigrations(sqliteD1, loadLocalMigrations(root));
      if (!options.silent && migResult.applied.length > 0) {
        console.log(
          `[openrin] Applied ${migResult.applied.length} D1 migration(s): ${migResult.applied.join(", ")}`,
        );
      }
    }

    const envCrons = parseWorkerCronsEnv(process.env.WORKER_CRONS);
    const crons =
      options.crons ?? (envCrons !== null ? envCrons : (wranglerCfg.triggers?.crons ?? []));
    cronHandle =
      typeof worker.scheduled === "function" && crons.length > 0
        ? startCronScheduler(crons, async ({ cron, scheduledTime }) => {
            await worker.scheduled!(
              { cron, scheduledTime, noRetry() {} },
              env,
              createExecutionContext(pendingTasks),
            );
          })
        : { stop() {} };

    const port = options.port ?? (Number.parseInt(process.env.PORT ?? "", 10) || 3000);
    const hostname = options.host ?? process.env.HOST ?? "0.0.0.0";
    const server = Bun.serve({
      hostname,
      port,
      fetch(request) {
        return worker.fetch!(request, env, createExecutionContext(pendingTasks));
      },
    });

    const boundPort = server.port ?? port;
    const displayHost = hostname === "0.0.0.0" ? "localhost" : hostname;
    const url = `http://${displayHost}:${boundPort}`;

    if (!options.silent) {
      console.log(
        [
          "",
          "OpenRin Self-Hosted Runtime (Bun)",
          `  URL:       ${url} (listening on ${hostname}:${boundPort})`,
          `  Data dir:  ${resolvedDataDir}`,
          `  SQLite DB: ${dbPath}`,
          `  Bindings:  ${enabledBindings.join(", ")}`,
          ...(crons.length > 0 ? [`  Crons:     ${crons.join(", ")}`] : []),
          "",
        ].join("\n"),
      );
    }

    let stopped = false;
    const onSigInt = () => onSignal("SIGINT");
    const onSigTerm = () => onSignal("SIGTERM");

    const stop = async () => {
      if (stopped) return;
      stopped = true;
      if (options.installSignalHandlers !== false) {
        process.off("SIGINT", onSigInt);
        process.off("SIGTERM", onSigTerm);
      }
      cronHandle.stop();
      await server.stop();
      await taskQueue?.shutdown(5_000);
      await settleWithTimeout([...pendingTasks], 3_000);
      sqliteD1.close();
    };

    const onSignal = (signal: string) => {
      if (!options.silent) console.log(`\n[openrin] Received ${signal}, shutting down...`);
      void stop().finally(() => process.exit(0));
    };

    if (options.installSignalHandlers !== false) {
      process.once("SIGINT", onSigInt);
      process.once("SIGTERM", onSigTerm);
    }

    return {
      port: boundPort,
      hostname,
      url,
      dataDir: resolvedDataDir,
      dbPath,
      bindings: enabledBindings,
      stop,
    };
  } catch (err) {
    cronHandle.stop();
    taskQueue?.stop();
    sqliteD1.close();
    throw err;
  }
}

export async function startApp(root = process.cwd(), args: readonly string[] = []): Promise<void> {
  await startSelfHostedServer(root, { ...parseStartArgs(args), installSignalHandlers: true });
}
