import { type BuildInfoDTO, type InferOutput, UpdateDeployVersionSchema } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { AppError, validateJson } from "@openrin/server/errors";
import {
  readDeployConfig,
  type StoredPluginDeployConfig,
  saveDeployConfig,
  toPublicStatus,
} from "./deploy-store.ts";
import {
  createInstallationAccessToken,
  getLatestWorkflowRun,
  getRinPluginsVariable,
  getRinVersionVariable,
  normalizeRinVersionSpec,
  syncRinVersionVariable,
  triggerWorkflowDispatch,
} from "./github-app.ts";
import { buildReleaseChannelsDto, fetchNpmDistTags } from "./npm-dist-tags.ts";

function getBuildInfo(pluginHost: ServerEnv["Variables"]["pluginHost"]): BuildInfoDTO | undefined {
  return pluginHost?.kernel.service("buildInfo") as BuildInfoDTO | undefined;
}

export function registerVersionRoutes(app: Router<ServerEnv>): void {
  app.get("/release-channels", async (c) => {
    c.header("Cache-Control", "no-store");
    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    const buildInfo = getBuildInfo(c.get("pluginHost"));
    const refresh = c.req.query("refresh") === "1";
    const releasePackage = buildInfo?.releasePackage || "@openrin/cli";

    const [distTags, configuredVersion] = await Promise.all([
      fetchNpmDistTags(releasePackage, { refresh }),
      cfg.app && cfg.installation?.repoFullName
        ? createInstallationAccessToken(cfg.app.id, cfg.app.privateKeyPem, cfg.installation.id)
            .then((token) => getRinVersionVariable(token, cfg.installation!.repoFullName))
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    return c.json(
      buildReleaseChannelsDto({
        buildInfo,
        configuredVersion,
        channels: distTags.channels,
        checkedAt: distTags.checkedAt,
        fetchError: distTags.fetchError,
      }),
    );
  });

  app.put(
    "/version",
    validateJson(UpdateDeployVersionSchema, "plugins.invalidVersionSpec"),
    async (c) => {
      const db = c.get("db");
      const cfg = await readDeployConfig(db);
      if (!cfg.app) throw new AppError("BAD_REQUEST", 400, "plugins.appNotConfigured");
      if (!cfg.installation?.repoFullName) {
        throw new AppError("BAD_REQUEST", 400, "plugins.installationNotFound");
      }

      const input = c.req.valid<InferOutput<typeof UpdateDeployVersionSchema>>("json");
      const normalized = normalizeRinVersionSpec(input.version);
      if (!normalized) {
        throw new AppError("VALIDATION_ERROR", 400, "plugins.invalidVersionSpec", {
          params: { version: input.version },
        });
      }

      const token = await createInstallationAccessToken(
        cfg.app.id,
        cfg.app.privateKeyPem,
        cfg.installation.id,
      );
      await syncRinVersionVariable(token, cfg.installation.repoFullName, normalized);

      const buildInfo = getBuildInfo(c.get("pluginHost"));
      const releasePackage = buildInfo?.releasePackage || "@openrin/cli";

      if (input.deploy === true) {
        await triggerWorkflowDispatch(
          token,
          cfg.installation.repoFullName,
          cfg.installation.workflowFile,
          cfg.installation.defaultBranch,
        );
        const [latestRun, plugins, distTags] = await Promise.all([
          getLatestWorkflowRun(
            token,
            cfg.installation.repoFullName,
            cfg.installation.workflowFile,
            cfg.installation.defaultBranch,
          ).catch(() => null),
          getRinPluginsVariable(token, cfg.installation.repoFullName).catch(() => []),
          fetchNpmDistTags(releasePackage),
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

        return c.json({
          status: toPublicStatus(next, plugins, {
            pluginsSyncError: null,
            configuredVersion: normalized,
          }),
          releaseChannels: buildReleaseChannelsDto({
            buildInfo,
            configuredVersion: normalized,
            channels: distTags.channels,
            checkedAt: distTags.checkedAt,
            fetchError: distTags.fetchError,
          }),
        });
      }

      const [plugins, distTags] = await Promise.all([
        getRinPluginsVariable(token, cfg.installation.repoFullName).catch(() => []),
        fetchNpmDistTags(releasePackage),
      ]);
      const next: StoredPluginDeployConfig = { ...cfg, pendingDeploy: true };
      await saveDeployConfig(db, next);

      return c.json({
        status: toPublicStatus(next, plugins, {
          pluginsSyncError: null,
          configuredVersion: normalized,
        }),
        releaseChannels: buildReleaseChannelsDto({
          buildInfo,
          configuredVersion: normalized,
          channels: distTags.channels,
          checkedAt: distTags.checkedAt,
          fetchError: distTags.fetchError,
        }),
      });
    },
  );
}
