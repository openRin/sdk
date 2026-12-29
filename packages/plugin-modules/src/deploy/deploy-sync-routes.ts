import {
  type InferOutput,
  SavePluginReposSchema,
  SelectPluginTargetSchema,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { AppError, isD1ReadOnlyOrQuotaError, validateJson } from "@openrin/server/errors";
import {
  readDeployConfig,
  type StoredPluginDeployConfig,
  saveDeployConfig,
  toPublicStatus,
} from "./deploy-store.ts";
import { registerVersionRoutes } from "./deploy-version-routes.ts";
import {
  createInstallationAccessToken,
  getLatestWorkflowRun,
  getRinPluginsVariable,
  getRinVersionVariable,
  listInstallationRepositories,
  listRepositoryBranches,
  listRepositoryWorkflows,
  normalizePluginRepoSpec,
  pickDefaultDeployBranch,
  pickDefaultDeployWorkflow,
  syncRinPluginsVariable,
  triggerWorkflowDispatch,
} from "./github-app.ts";

export function registerSyncRoutes(app: Router<ServerEnv>): void {
  app.get("/status", async (c) => {
    c.header("Cache-Control", "no-store");
    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    const refresh = c.req.query("refresh") === "1";
    const queryRepo = c.req.query("repo")?.trim();

    if (cfg.app && cfg.installation) {
      try {
        const token = await createInstallationAccessToken(
          cfg.app.id,
          cfg.app.privateKeyPem,
          cfg.installation.id,
        );
        const targetRepo = cfg.installation.repoFullName;
        if (!refresh) {
          const [plugins, configuredVersion] = targetRepo
            ? await Promise.all([
                getRinPluginsVariable(token, targetRepo),
                getRinVersionVariable(token, targetRepo).catch(() => null),
              ])
            : [[], null];
          return c.json(
            toPublicStatus(cfg, plugins, { pluginsSyncError: null, configuredVersion }),
          );
        }
        const [repos, plugins, configuredVersion] = await Promise.all([
          listInstallationRepositories(token),
          targetRepo ? getRinPluginsVariable(token, targetRepo) : Promise.resolve([]),
          targetRepo
            ? getRinVersionVariable(token, targetRepo).catch(() => null)
            : Promise.resolve(null),
        ]);
        const inspectRepo =
          queryRepo && repos.some((r) => r.fullName === queryRepo) ? queryRepo : targetRepo;
        const [workflows, branches, latestRun] = await Promise.all([
          inspectRepo ? listRepositoryWorkflows(token, inspectRepo) : Promise.resolve([]),
          inspectRepo
            ? listRepositoryBranches(token, inspectRepo).catch(() => [])
            : Promise.resolve([]),
          targetRepo
            ? getLatestWorkflowRun(
                token,
                targetRepo,
                cfg.installation.workflowFile,
                cfg.installation.defaultBranch,
              )
            : Promise.resolve(null),
        ]);
        if (latestRun && JSON.stringify(latestRun) !== JSON.stringify(cfg.lastDeploy)) {
          cfg.lastDeploy = latestRun;
          try {
            await saveDeployConfig(db, cfg);
          } catch (saveErr) {
            if (!isD1ReadOnlyOrQuotaError(saveErr)) throw saveErr;
          }
        }
        return c.json(
          toPublicStatus(cfg, plugins, {
            pluginsSyncError: null,
            configuredVersion,
            availableRepos: repos,
            availableBranches: branches,
            availableWorkflows: workflows,
          }),
        );
      } catch (err) {
        return c.json(
          toPublicStatus(cfg, [], {
            pluginsSyncError: err instanceof Error ? err.message : "Failed to read RIN_PLUGINS",
          }),
        );
      }
    }

    return c.json(toPublicStatus(cfg, [], { configuredVersion: null }));
  });

  app.patch(
    "/target",
    validateJson(SelectPluginTargetSchema, "plugins.invalidTargetPayload"),
    async (c) => {
      const db = c.get("db");
      const cfg = await readDeployConfig(db);
      if (!cfg.app) throw new AppError("BAD_REQUEST", 400, "plugins.appNotConfigured");
      if (!cfg.installation) {
        throw new AppError("BAD_REQUEST", 400, "plugins.installationNotFound");
      }

      const input = c.req.valid<InferOutput<typeof SelectPluginTargetSchema>>("json");
      const token = await createInstallationAccessToken(
        cfg.app.id,
        cfg.app.privateKeyPem,
        cfg.installation.id,
      );
      const [workflows, branches, plugins] = await Promise.all([
        listRepositoryWorkflows(token, input.repoFullName),
        listRepositoryBranches(token, input.repoFullName).catch(() => []),
        getRinPluginsVariable(token, input.repoFullName).catch(() => []),
      ]);
      const workflowFile = input.workflowFile || pickDefaultDeployWorkflow(workflows);
      const defaultBranch =
        input.defaultBranch ||
        pickDefaultDeployBranch(workflowFile, cfg.installation.defaultBranch || "main", branches);

      const next: StoredPluginDeployConfig = {
        ...cfg,
        installation: {
          ...cfg.installation,
          repoFullName: input.repoFullName,
          defaultBranch,
          workflowFile,
        },
      };
      await saveDeployConfig(db, next);

      return c.json(
        toPublicStatus(next, plugins, {
          availableBranches: branches,
          availableWorkflows: workflows,
        }),
      );
    },
  );

  app.put("/repos", validateJson(SavePluginReposSchema, "plugins.invalidRepoSpec"), async (c) => {
    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    if (!cfg.app) throw new AppError("BAD_REQUEST", 400, "plugins.appNotConfigured");
    if (!cfg.installation?.repoFullName) {
      throw new AppError("BAD_REQUEST", 400, "plugins.installationNotFound");
    }

    const input = c.req.valid<InferOutput<typeof SavePluginReposSchema>>("json");
    const normalized: string[] = [];
    const seen = new Set<string>();

    for (const raw of input.plugins) {
      const spec = normalizePluginRepoSpec(raw);
      if (!spec) {
        throw new AppError("VALIDATION_ERROR", 400, "plugins.invalidRepoSpec", {
          params: { spec: raw },
        });
      }
      if (!seen.has(spec)) {
        seen.add(spec);
        normalized.push(spec);
      }
    }

    const token = await createInstallationAccessToken(
      cfg.app.id,
      cfg.app.privateKeyPem,
      cfg.installation.id,
    );
    await syncRinPluginsVariable(token, cfg.installation.repoFullName, normalized);

    const next: StoredPluginDeployConfig = { ...cfg, pendingDeploy: true };
    await saveDeployConfig(db, next);

    return c.json(toPublicStatus(next, normalized, { pluginsSyncError: null }));
  });

  app.post("/deploy", async (c) => {
    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    if (!cfg.app) throw new AppError("BAD_REQUEST", 400, "plugins.appNotConfigured");
    if (!cfg.installation?.repoFullName) {
      throw new AppError("BAD_REQUEST", 400, "plugins.installationNotFound");
    }

    const token = await createInstallationAccessToken(
      cfg.app.id,
      cfg.app.privateKeyPem,
      cfg.installation.id,
    );
    await triggerWorkflowDispatch(
      token,
      cfg.installation.repoFullName,
      cfg.installation.workflowFile,
      cfg.installation.defaultBranch,
    );

    const [latestRun, plugins] = await Promise.all([
      getLatestWorkflowRun(
        token,
        cfg.installation.repoFullName,
        cfg.installation.workflowFile,
        cfg.installation.defaultBranch,
      ).catch(() => null),
      getRinPluginsVariable(token, cfg.installation.repoFullName).catch(() => []),
    ]);

    const next: StoredPluginDeployConfig = {
      ...cfg,
      pendingDeploy: false,
      lastDeploy: latestRun ?? {
        status: "queued",
        conclusion: null,
        triggeredAt: new Date().toISOString(),
        workflowFile: cfg.installation.workflowFile,
        ref: cfg.installation.defaultBranch,
      },
    };
    await saveDeployConfig(db, next);

    return c.json(toPublicStatus(next, plugins, { pluginsSyncError: null }));
  });

  app.get("/deploy-status", async (c) => {
    c.header("Cache-Control", "no-store");
    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    if (!cfg.app || !cfg.installation?.repoFullName) {
      return c.json({ lastDeploy: cfg.lastDeploy });
    }

    let latestRun: StoredPluginDeployConfig["lastDeploy"];
    try {
      const token = await createInstallationAccessToken(
        cfg.app.id,
        cfg.app.privateKeyPem,
        cfg.installation.id,
      );
      latestRun = await getLatestWorkflowRun(
        token,
        cfg.installation.repoFullName,
        cfg.installation.workflowFile,
        cfg.installation.defaultBranch,
      );
    } catch (err) {
      return c.json({
        lastDeploy: cfg.lastDeploy,
        syncError: err instanceof Error ? err.message : "Failed to fetch deploy status",
      });
    }
    if (latestRun && JSON.stringify(latestRun) !== JSON.stringify(cfg.lastDeploy)) {
      cfg.lastDeploy = latestRun;
      try {
        await saveDeployConfig(db, cfg);
      } catch (saveErr) {
        if (!isD1ReadOnlyOrQuotaError(saveErr)) throw saveErr;
      }
    }
    return c.json({ lastDeploy: latestRun ?? cfg.lastDeploy });
  });

  registerVersionRoutes(app);
}
