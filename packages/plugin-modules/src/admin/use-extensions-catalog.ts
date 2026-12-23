import { type AdminTranslateFn, toastApiError } from "@openrin/admin-runtime";
import {
  type OfficialPluginCatalogDTO,
  type OfficialPluginCatalogItemDTO,
  type PluginDeployStatusDTO,
  type PluginRuntimeInfoDTO,
  resolveLocalizedMetadata,
} from "@openrin/contracts";
import { confirmDialog, toast } from "@openrin/ui";
import { computed, type Ref, ref } from "vue";
import { pluginDeployApi } from "./deploy-api.ts";
import {
  buildOfficialDocsUrl,
  type ExtensionFilter,
  normalizeRepoKey,
} from "./official-catalog-helpers.ts";

export function useExtensionsCatalog(deps: {
  t: AdminTranslateFn;
  locale: Ref<string>;
  deployStatus: Ref<PluginDeployStatusDTO | null>;
  getPluginLabel: (plugin: PluginRuntimeInfoDTO) => string;
}) {
  const cachedCatalog = pluginDeployApi.peekOfficialCatalog();
  const catalog = ref<OfficialPluginCatalogDTO | null>(cachedCatalog ?? null);
  const catalogLoading = ref(false);
  const catalogError = ref<string | null>(cachedCatalog?.fetchError ?? null);
  const extensionFilter = ref<ExtensionFilter>("all");
  const mutatingRepoKey = ref<string | null>(null);
  const deployingQuick = ref(false);

  let loadPromise: Promise<void> | null = null;

  const isDeployConnected = computed(() =>
    Boolean(deps.deployStatus.value?.app && deps.deployStatus.value?.installation?.repoFullName),
  );
  const hasPendingDeploy = computed(() =>
    Boolean(isDeployConnected.value && deps.deployStatus.value?.hasPendingChanges),
  );
  const catalogItems = computed<readonly OfficialPluginCatalogItemDTO[]>(
    () => catalog.value?.plugins ?? [],
  );
  const docsBaseUrl = computed(() => catalog.value?.docsBaseUrl || "https://docs.openrin.org");

  function getCatalogLabel(item: OfficialPluginCatalogItemDTO): string {
    return resolveLocalizedMetadata(item, deps.locale.value).name;
  }

  function getCatalogDescription(item: OfficialPluginCatalogItemDTO): string {
    return resolveLocalizedMetadata(item, deps.locale.value).description;
  }

  function getDocsUrl(docsPath: string): string {
    return buildOfficialDocsUrl(docsBaseUrl.value, docsPath, deps.locale.value);
  }

  async function loadCatalog(refresh = false): Promise<void> {
    if (!refresh && loadPromise) return loadPromise;
    catalogLoading.value = true;
    const task = (async () => {
      try {
        const res = await pluginDeployApi.getOfficialCatalog(refresh);
        catalog.value = res;
        catalogError.value = res.fetchError ?? null;
      } catch (err) {
        catalogError.value = err instanceof Error ? err.message : deps.t("common.error");
      } finally {
        catalogLoading.value = false;
        loadPromise = null;
      }
    })();
    loadPromise = task;
    return task;
  }

  async function addOfficialPlugin(item: OfficialPluginCatalogItemDTO): Promise<void> {
    if (!isDeployConnected.value || !deps.deployStatus.value) return;
    const repoKey = normalizeRepoKey(item.repo);
    mutatingRepoKey.value = repoKey;
    try {
      const next = await pluginDeployApi.savePluginRepos([
        ...deps.deployStatus.value.plugins,
        item.spec,
      ]);
      deps.deployStatus.value = next;
      toast.success(deps.t("adminPlugins.repoSyncedToEnvToast"));
    } catch (err) {
      toastApiError(err, deps.t("common.error"));
    } finally {
      mutatingRepoKey.value = null;
    }
  }

  async function cancelPendingOfficialPlugin(
    item: OfficialPluginCatalogItemDTO,
    pendingSpec: string,
  ): Promise<void> {
    if (!isDeployConnected.value || !deps.deployStatus.value) return;
    const repoKey = normalizeRepoKey(item.repo);
    mutatingRepoKey.value = repoKey;
    try {
      const next = await pluginDeployApi.savePluginRepos(
        deps.deployStatus.value.plugins.filter((s) => s !== pendingSpec),
      );
      deps.deployStatus.value = next;
      toast.success(deps.t("adminPlugins.repoRemovedFromEnvToast"));
    } catch (err) {
      toastApiError(err, deps.t("common.error"));
    } finally {
      mutatingRepoKey.value = null;
    }
  }

  async function removeInstalledFromDeploy(
    plugin: PluginRuntimeInfoDTO,
    deploySpec: string,
  ): Promise<void> {
    if (!isDeployConnected.value || !deps.deployStatus.value) return;
    const ok = await confirmDialog({
      title: deps.t("adminPlugins.removeRepoTitle"),
      description: deps.t("adminPlugins.removeRepoDesc", {
        repo: `${deps.getPluginLabel(plugin)} (${deploySpec})`,
      }),
      confirmLabel: deps.t("common.delete"),
      cancelLabel: deps.t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    mutatingRepoKey.value = normalizeRepoKey(deploySpec) || plugin.id;
    try {
      const next = await pluginDeployApi.savePluginRepos(
        deps.deployStatus.value.plugins.filter((s) => s !== deploySpec),
      );
      deps.deployStatus.value = next;
      toast.success(deps.t("adminPlugins.repoRemovedFromEnvToast"));
    } catch (err) {
      toastApiError(err, deps.t("common.error"));
    } finally {
      mutatingRepoKey.value = null;
    }
  }

  async function triggerQuickDeploy(): Promise<void> {
    const status = deps.deployStatus.value;
    if (!status?.app || !status.installation) return;
    const ok = await confirmDialog({
      title: deps.t("adminPlugins.deployConfirmTitle"),
      description: deps.t("adminPlugins.deployConfirmDesc", {
        count: status.plugins.length,
        branch: status.installation.defaultBranch,
        workflow: status.installation.workflowFile,
      }),
      confirmLabel: deps.t("adminPlugins.deployNow"),
      cancelLabel: deps.t("common.cancel"),
    });
    if (!ok) return;
    deployingQuick.value = true;
    try {
      deps.deployStatus.value = await pluginDeployApi.triggerPluginDeploy();
      toast.success(deps.t("adminPlugins.deployTriggeredToast"));
    } catch (err) {
      toastApiError(err, deps.t("common.error"));
    } finally {
      deployingQuick.value = false;
    }
  }

  async function copyRepoSpec(spec: string): Promise<void> {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard API unavailable");
      }
      await navigator.clipboard.writeText(spec);
      toast.success(deps.t("adminModules.repoSpecCopied", { spec }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : deps.t("common.error"));
    }
  }

  function openExternalUrl(url: string): void {
    window.open(url, "_blank", "noopener,noreferrer");
  }

  return {
    catalog,
    catalogItems,
    catalogLoading,
    catalogError,
    extensionFilter,
    mutatingRepoKey,
    deployingQuick,
    isDeployConnected,
    hasPendingDeploy,
    getCatalogLabel,
    getCatalogDescription,
    getDocsUrl,
    loadCatalog,
    addOfficialPlugin,
    cancelPendingOfficialPlugin,
    removeInstalledFromDeploy,
    triggerQuickDeploy,
    copyRepoSpec,
    openExternalUrl,
  };
}
