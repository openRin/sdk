import {
  apiRequest,
  cachedGet,
  mutateJson,
  patchCache,
  peekCache,
  setCache,
} from "@openrin/admin-runtime";
import type {
  CreateGitHubAppManifestInput,
  OfficialPluginCatalogDTO,
  PluginDeployRunDTO,
  PluginDeployStatusDTO,
  ReleaseChannelsDTO,
  SelectPluginTargetInput,
} from "@openrin/contracts";

export const pluginDeployApi = {
  peekPluginDeployStatus(): PluginDeployStatusDTO | undefined {
    return peekCache<PluginDeployStatusDTO>("/api/v1/admin/plugins/status");
  },

  async getPluginDeployStatus(
    refresh = false,
    repo?: string,
    force = false,
  ): Promise<PluginDeployStatusDTO> {
    if (!refresh && !repo) {
      return cachedGet<PluginDeployStatusDTO>("/api/v1/admin/plugins/status", force);
    }
    const params = new URLSearchParams();
    if (refresh) params.set("refresh", "1");
    if (repo) params.set("repo", repo);
    const qs = params.toString();
    const res = await apiRequest<PluginDeployStatusDTO>(
      `/api/v1/admin/plugins/status${qs ? `?${qs}` : ""}`,
    );
    if (!repo) {
      setCache("/api/v1/admin/plugins/status", res);
    }
    return res;
  },

  createGitHubAppManifest(
    input: CreateGitHubAppManifestInput = {},
  ): Promise<{ actionUrl: string; manifestJson: string; state: string }> {
    return mutateJson("POST", "/api/v1/admin/plugins/github-app/manifest", input);
  },

  async syncGitHubAppInstallations(): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>(
      "POST",
      "/api/v1/admin/plugins/github-app/sync-installations",
    );
    setCache("/api/v1/admin/plugins/status", res);
    return res;
  },

  async updatePluginDeployTarget(input: SelectPluginTargetInput): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>(
      "PATCH",
      "/api/v1/admin/plugins/target",
      input,
    );
    setCache("/api/v1/admin/plugins/status", res);
    return res;
  },

  async savePluginRepos(plugins: string[]): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>("PUT", "/api/v1/admin/plugins/repos", {
      plugins,
    });
    setCache("/api/v1/admin/plugins/status", res);
    return res;
  },

  async triggerPluginDeploy(): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>("POST", "/api/v1/admin/plugins/deploy");
    setCache("/api/v1/admin/plugins/status", res);
    return res;
  },

  async getPluginDeployRunStatus(): Promise<{ lastDeploy: PluginDeployRunDTO | null }> {
    const res = await apiRequest<{ lastDeploy: PluginDeployRunDTO | null }>(
      "/api/v1/admin/plugins/deploy-status",
    );
    patchCache<PluginDeployStatusDTO>("/api/v1/admin/plugins/status", (prev) => ({
      ...prev,
      lastDeploy: res.lastDeploy,
    }));
    return res;
  },

  async disconnectGitHubApp(): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>(
      "DELETE",
      "/api/v1/admin/plugins/github-app",
    );
    setCache("/api/v1/admin/plugins/status", res);
    return res;
  },

  peekReleaseChannels(): ReleaseChannelsDTO | undefined {
    return peekCache<ReleaseChannelsDTO>("/api/v1/admin/plugins/release-channels");
  },

  async getReleaseChannels(refresh = false): Promise<ReleaseChannelsDTO> {
    if (!refresh) {
      return cachedGet<ReleaseChannelsDTO>("/api/v1/admin/plugins/release-channels", false);
    }
    const res = await apiRequest<ReleaseChannelsDTO>(
      "/api/v1/admin/plugins/release-channels?refresh=1",
    );
    setCache("/api/v1/admin/plugins/release-channels", res);
    return res;
  },

  async updateDeployVersion(
    version: string,
    deploy = false,
  ): Promise<{ status: PluginDeployStatusDTO; releaseChannels: ReleaseChannelsDTO }> {
    const res = await mutateJson<{
      status: PluginDeployStatusDTO;
      releaseChannels: ReleaseChannelsDTO;
    }>("PUT", "/api/v1/admin/plugins/version", { version, deploy });
    setCache("/api/v1/admin/plugins/status", res.status);
    setCache("/api/v1/admin/plugins/release-channels", res.releaseChannels);
    return res;
  },

  peekOfficialCatalog(): OfficialPluginCatalogDTO | undefined {
    return peekCache<OfficialPluginCatalogDTO>("/api/v1/admin/plugins/catalog");
  },

  async getOfficialCatalog(refresh = false): Promise<OfficialPluginCatalogDTO> {
    if (!refresh) {
      return cachedGet<OfficialPluginCatalogDTO>("/api/v1/admin/plugins/catalog", false);
    }
    const res = await apiRequest<OfficialPluginCatalogDTO>(
      "/api/v1/admin/plugins/catalog?refresh=1",
    );
    setCache("/api/v1/admin/plugins/catalog", res);
    return res;
  },
};
