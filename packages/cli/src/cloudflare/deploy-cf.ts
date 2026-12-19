import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildApp } from "../commands/build.ts";
import { loadRinAppConfig } from "../config.ts";
import { fetchRemoteWorkerBindings, mergeRemoteBindingsIntoWranglerConfig } from "./cf-bindings.ts";
import {
  ensureD1Database,
  ensureD1ReadReplication,
  ensureQueue,
  extractDeployedUrl,
  isD1PermissionError,
  type ParsedRootWranglerConfig,
  PLACEHOLDER_D1_ID,
  readPluginWorkerRoutes,
  resolveD1DatabaseIdFromBindings,
  resolveD1Location,
  resolveDeployTargetNames,
  resolveQueueName,
  runCapture,
} from "./deploy-cf-helpers.ts";

export {
  extractDeployedUrl,
  isD1PermissionError,
  readPluginWorkerRoutes,
  resolveD1DatabaseIdFromBindings,
  resolveD1Location,
  resolveDeployTargetNames,
  resolveQueueName,
} from "./deploy-cf-helpers.ts";

export interface PostDeployHookContext {
  root: string;
  workerName: string;
  apiToken?: string;
  accountId?: string;
  isWorkersCi: boolean;
  clientDistDir: string;
  distConfig: ParsedRootWranglerConfig;
  remoteBindings: readonly unknown[];
  pluginWorkerRoutes?: readonly string[];
}

export async function deployCloudflareWorker(root = process.cwd()): Promise<void> {
  const isWorkersCi = process.env.WORKERS_CI === "1";
  const wranglerPath = resolve(root, "wrangler.jsonc");
  const parsedRoot = Bun.JSONC.parse(
    readFileSync(wranglerPath, "utf8"),
  ) as ParsedRootWranglerConfig;
  const rootD1 = parsedRoot.d1_databases?.[0];
  const hasProvisionedD1 = Boolean(rootD1?.database_id && rootD1.database_id !== PLACEHOLDER_D1_ID);
  const hasExplicitOverrides = Boolean(
    process.env.WORKER_NAME?.trim() || process.env.DB_NAME?.trim(),
  );
  const useProvisionedConfig = hasProvisionedD1 && !hasExplicitOverrides;

  const { workerName, dbName } = resolveDeployTargetNames(parsedRoot);
  const d1Location = resolveD1Location();
  const queueName = resolveQueueName(parsedRoot, workerName);

  if (
    !useProvisionedConfig &&
    !isWorkersCi &&
    (workerName === "rin-server" || dbName === "rin") &&
    process.env.ALLOW_PROD_DEPLOY !== "true"
  ) {
    throw new Error(
      `Refusing to target protected resource (${workerName} / ${dbName}) without ALLOW_PROD_DEPLOY=true.`,
    );
  }

  const distWranglerRel = ".rin/dist/web/server/wrangler.json";
  const distWranglerPath = resolve(root, distWranglerRel);
  if (!(isWorkersCi && existsSync(distWranglerPath))) {
    rmSync(resolve(root, ".rin/dist"), { recursive: true, force: true });
    await buildApp(root);
  }

  const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const remoteBindings =
    apiToken && accountId
      ? await fetchRemoteWorkerBindings({ accountId, apiToken, workerName })
      : [];

  let dbId: string | null =
    process.env.DB_ID?.trim() ||
    (useProvisionedConfig ? rootD1!.database_id! : null) ||
    resolveD1DatabaseIdFromBindings(remoteBindings, rootD1?.binding || "DB");

  if (!dbId) {
    try {
      dbId = await ensureD1Database(root, dbName, d1Location);
    } catch (err) {
      if (isWorkersCi && isD1PermissionError(err)) {
        console.warn(
          "Workers Builds token lacks D1 permission; proceeding without explicit database_id.",
        );
        dbId = null;
      } else {
        throw err;
      }
    }
  }

  if (dbId) await ensureD1ReadReplication(dbId);

  try {
    await ensureQueue(root, queueName);
  } catch (err) {
    if (isWorkersCi && isD1PermissionError(err)) {
      console.warn(
        `Build token lacks Queues:Edit permission; skipped creating queue "${queueName}".`,
      );
    } else {
      throw err;
    }
  }

  let distConfig = JSON.parse(readFileSync(distWranglerPath, "utf8")) as ParsedRootWranglerConfig;
  distConfig.name = workerName;
  distConfig.queues = {
    producers: [{ binding: "TASK_QUEUE", queue: queueName }],
    consumers: [{ queue: queueName, max_batch_size: 1 }],
  };
  if (distConfig.workers_dev === undefined && !useProvisionedConfig) {
    distConfig.workers_dev = true;
  }
  if (Array.isArray(distConfig.d1_databases) && distConfig.d1_databases.length > 0) {
    const nextD1 = { ...distConfig.d1_databases[0], database_name: dbName };
    if (dbId) nextD1.database_id = dbId;
    else delete nextD1.database_id;
    distConfig.d1_databases[0] = nextD1;
  }

  const crons = (process.env.WORKER_CRONS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (crons.length > 0) distConfig.triggers = { ...(distConfig.triggers ?? {}), crons };

  const customDomains = (process.env.WORKER_CUSTOM_DOMAINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (customDomains.length > 0) {
    distConfig.routes = customDomains.map((pattern) => ({ pattern, custom_domain: true }));
    distConfig.vars = { ...(distConfig.vars ?? {}), SITE_ORIGIN: `https://${customDomains[0]}` };
  }

  const appConfig = await loadRinAppConfig(root);
  const postDeployMod = appConfig.postDeployHookModule
    ? await (async () => {
        const spec = appConfig.postDeployHookModule!;
        const resolved =
          spec.startsWith(".") || spec.startsWith("/")
            ? resolve(root, spec)
            : createRequire(resolve(root, "package.json")).resolve(spec);
        return (await import(pathToFileURL(resolved).href)) as {
          prepareConfig?: (ctx: PostDeployHookContext) => Promise<void>;
          postDeploy?: (ctx: PostDeployHookContext) => Promise<string | null | undefined>;
        };
      })()
    : null;

  const pluginWorkerRoutes = readPluginWorkerRoutes(root);
  const hookCtx: PostDeployHookContext = {
    root,
    workerName,
    apiToken,
    accountId,
    isWorkersCi,
    clientDistDir: resolve(root, ".rin/dist/web/client"),
    distConfig,
    remoteBindings,
    ...(pluginWorkerRoutes.length > 0 ? { pluginWorkerRoutes } : {}),
  };
  if (postDeployMod?.prepareConfig) await postDeployMod.prepareConfig(hookCtx);

  if (remoteBindings.length > 0) {
    const { config: mergedConfig, preserved } = mergeRemoteBindingsIntoWranglerConfig(
      distConfig,
      remoteBindings,
    );
    distConfig = mergedConfig as ParsedRootWranglerConfig;
    hookCtx.distConfig = distConfig;
    if (preserved.length > 0) {
      console.log(
        `Preserved ${preserved.length} Cloudflare Dashboard binding(s) for "${workerName}": ${preserved.join(", ")}`,
      );
    }
  }
  writeFileSync(distWranglerPath, JSON.stringify(distConfig, null, 2), "utf8");

  if (dbId) {
    console.log(`Applying remote D1 migrations for "${dbName}"...`);
    try {
      runCapture(
        [
          "bun",
          "x",
          "wrangler",
          "d1",
          "migrations",
          "apply",
          "DB",
          "--remote",
          "-y",
          "--config",
          distWranglerRel,
        ],
        root,
        { CI: "true" },
      );
    } catch (err) {
      if (isWorkersCi && isD1PermissionError(err)) {
        console.warn("Build token lacks D1:Edit permission; skipped CLI migrations.");
      } else {
        throw err;
      }
    }
  }

  console.log(`Deploying Worker "${workerName}"...`);
  const deployOutput = runCapture(
    ["bun", "x", "wrangler", "deploy", "--keep-vars", "--config", distWranglerRel],
    root,
    { CI: "true" },
  );

  const hookUrl = postDeployMod?.postDeploy ? await postDeployMod.postDeploy(hookCtx) : null;
  const deployedUrl =
    (customDomains[0] ? `https://${customDomains[0]}` : null) ??
    hookUrl ??
    extractDeployedUrl(deployOutput, workerName);
  if (deployedUrl) {
    console.log(`\nDeployed URL: ${deployedUrl}`);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `url=${deployedUrl}\n`, "utf8");
    }
  } else if (process.env.WORKERS_CI === "1") {
    console.log(`\nWorker "${workerName}" deployed via Workers Builds.`);
  } else {
    throw new Error("Wrangler deploy completed, but no *.workers.dev URL was found in output.");
  }
}
