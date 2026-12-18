import {
  checkPendingMigrations,
  coreApi,
  setModuleStates,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-runtime";
import {
  type ModuleStateMap,
  type PluginDeployStatusDTO,
  type PluginOrphanDataDTO,
  type PluginRuntimeInfoDTO,
  resolveLocalizedMetadata,
} from "@openrin/contracts";
import { confirmDialog, toast } from "@openrin/ui";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  isGhAppCallbackValue,
  type ModulesTab,
  resolveModulesRouteState,
} from "../plugin-deploy/helpers.ts";
import { pluginDeployApi } from "./deploy-api.ts";

export function useModulesPage() {
  const { t, tryT, locale } = useAdminI18n();
  const route = useRoute();
  const router = useRouter();

  const plugins = ref<PluginRuntimeInfoDTO[]>([]);
  const orphans = ref<PluginOrphanDataDTO[]>([]);
  const modules = ref<ModuleStateMap | null>(null);
  const loading = ref(true);
  const saving = ref(false);

  const activeTab = ref<ModulesTab>(resolveModulesRouteState(route.path, route.query).tab);
  const searchQuery = ref("");

  const configDialogOpen = ref(false);
  const activeConfigPlugin = ref<PluginRuntimeInfoDTO | null>(null);

  const purgeDialogOpen = ref(false);
  const activePurgeId = ref<string | null>(null);
  const activePurgeName = ref("");

  const deployStatus = ref<PluginDeployStatusDTO | null>(
    pluginDeployApi.peekPluginDeployStatus() ?? null,
  );

  function getPluginLabel(plugin: PluginRuntimeInfoDTO): string {
    const resolved = resolveLocalizedMetadata(plugin, locale.value);
    if (resolved.name !== plugin.name) return resolved.name;
    if (plugin.community || plugin.kind === "theme") return plugin.name;
    return tryT(`adminModules.mod_${plugin.id.replaceAll("-", "_")}`) ?? plugin.name;
  }

  function getPluginDescription(plugin: PluginRuntimeInfoDTO): string {
    return resolveLocalizedMetadata(plugin, locale.value).description;
  }

  function matchesQuery(plugin: PluginRuntimeInfoDTO, q: string): boolean {
    if (!q) return true;
    const needle = q.toLowerCase();
    return [
      plugin.id,
      plugin.name,
      getPluginLabel(plugin),
      getPluginDescription(plugin),
      ...plugin.providedServices,
      ...plugin.requiredServices,
    ].some((item) => item.toLowerCase().includes(needle));
  }

  const builtinPlugins = computed(() => plugins.value.filter((p) => !p.community));
  const communityPlugins = computed(() => plugins.value.filter((p) => p.community));
  const installedThemes = computed(() => plugins.value.filter((p) => p.kind === "theme"));
  const themesModuleEnabled = computed(() => modules.value?.themes !== false);

  const trimmedSearch = computed(() => searchQuery.value.trim());
  const currentTabPlugins = computed(() =>
    activeTab.value === "builtin" ? builtinPlugins.value : communityPlugins.value,
  );
  const otherTabPlugins = computed(() =>
    activeTab.value === "builtin" ? communityPlugins.value : builtinPlugins.value,
  );
  const filteredPlugins = computed(() =>
    currentTabPlugins.value.filter((p) => matchesQuery(p, trimmedSearch.value)),
  );
  const otherTabMatchCount = computed(() => {
    if (!trimmedSearch.value) return 0;
    return otherTabPlugins.value.filter((p) => matchesQuery(p, trimmedSearch.value)).length;
  });

  const manageBadgeMeta = computed(() => {
    if (!deployStatus.value) return null;
    if (deployStatus.value.installation) {
      return { label: t("adminModules.appConnectedBadge"), tone: "success" as const };
    }
    if (deployStatus.value.app) {
      return { label: t("adminModules.appNeedsInstallBadge"), tone: "accent" as const };
    }
    return { label: t("adminModules.appUnconfiguredBadge"), tone: "muted" as const };
  });

  async function refreshAll(force = false) {
    try {
      const [settingsRes, runtimeRes] = await Promise.all([
        coreApi.getAdminSettings(force),
        coreApi.getPluginRuntime(),
      ]);
      modules.value = { ...settingsRes.modules };
      setModuleStates(settingsRes.modules);
      plugins.value = runtimeRes.plugins;
      orphans.value = runtimeRes.orphans;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.error"));
    } finally {
      loading.value = false;
    }
  }

  function applyRouteQuery(): void {
    const resolved = resolveModulesRouteState(route.path, route.query);
    activeTab.value = resolved.tab;
    const rawGhApp = Array.isArray(route.query.gh_app) ? route.query.gh_app[0] : route.query.gh_app;
    if (resolved.shouldCanonicalize && !isGhAppCallbackValue(rawGhApp ?? undefined)) {
      void router.replace({ path: "/modules", query: resolved.canonicalQuery });
    }
  }

  function setTab(next: ModulesTab): void {
    activeTab.value = next;
    void router.replace({
      path: "/modules",
      query: {
        ...route.query,
        manage: undefined,
        deploy: undefined,
        tab: next === "builtin" ? undefined : next,
      },
    });
  }

  function handleDeployStatusChange(next: PluginDeployStatusDTO): void {
    deployStatus.value = next;
  }

  watch(
    () =>
      [
        route.path,
        route.query.tab,
        route.query.manage,
        route.query.deploy,
        route.query.gh_app,
      ] as const,
    () => {
      applyRouteQuery();
    },
  );

  onMounted(async () => {
    applyRouteQuery();
    if (activeTab.value !== "deploy") {
      void pluginDeployApi
        .getPluginDeployStatus(false, undefined, false)
        .then((s) => {
          deployStatus.value = s;
        })
        .catch(() => {});
    }
    await refreshAll(false);
  });

  async function toggleModule(id: string) {
    if (!modules.value) return;
    saving.value = true;
    const nextEnabled = !modules.value[id];
    const next = { ...modules.value, [id]: nextEnabled };
    try {
      await coreApi.updateModules({ modules: { [id]: nextEnabled } });
      modules.value = next;
      setModuleStates(next);
      await refreshAll(true);
      void checkPendingMigrations(true);
      toast.success(t("adminModules.saved"));
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      saving.value = false;
    }
  }

  async function confirmDisableModule(plugin: PluginRuntimeInfoDTO) {
    const ok = await confirmDialog({
      title: t("adminConfirm.disableModuleTitle"),
      description: t("adminConfirm.disableModuleDesc", { name: getPluginLabel(plugin) }),
      confirmLabel: t("common.disable"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await toggleModule(plugin.id);
  }

  function openConfig(plugin: PluginRuntimeInfoDTO) {
    activeConfigPlugin.value = plugin;
    configDialogOpen.value = true;
  }

  function openPurge(id: string, name: string) {
    activePurgeId.value = id;
    activePurgeName.value = name;
    purgeDialogOpen.value = true;
  }

  function findFallbackTheme(plugin: PluginRuntimeInfoDTO): PluginRuntimeInfoDTO | null {
    return installedThemes.value.find((t) => t.id !== plugin.id) ?? null;
  }

  async function activateTheme(plugin: PluginRuntimeInfoDTO) {
    saving.value = true;
    try {
      await coreApi.updateTheme({ activeThemeId: plugin.id });
      await refreshAll(true);
      toast.success(t("adminModules.themeActivated", { name: getPluginLabel(plugin) }));
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      saving.value = false;
    }
  }

  async function confirmDisableTheme(plugin: PluginRuntimeInfoDTO) {
    const fallback = findFallbackTheme(plugin);
    if (!fallback) return;
    const ok = await confirmDialog({
      title: t("adminConfirm.disableThemeTitle"),
      description: t("adminConfirm.disableThemeDesc", {
        name: getPluginLabel(plugin),
        fallback: getPluginLabel(fallback),
      }),
      confirmLabel: t("common.disable"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    saving.value = true;
    try {
      await coreApi.updateTheme({ activeThemeId: fallback.id });
      await refreshAll(true);
      toast.success(
        t("adminModules.themeDisabled", {
          name: getPluginLabel(plugin),
          fallback: getPluginLabel(fallback),
        }),
      );
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      saving.value = false;
    }
  }

  function switchToOtherTab() {
    setTab(activeTab.value === "builtin" ? "community" : "builtin");
  }

  return {
    t,
    router,
    orphans,
    loading,
    saving,
    activeTab,
    searchQuery,
    configDialogOpen,
    activeConfigPlugin,
    purgeDialogOpen,
    activePurgeId,
    activePurgeName,
    deployStatus,
    builtinPlugins,
    communityPlugins,
    themesModuleEnabled,
    trimmedSearch,
    filteredPlugins,
    otherTabMatchCount,
    manageBadgeMeta,
    getPluginLabel,
    getPluginDescription,
    refreshAll,
    toggleModule,
    confirmDisableModule,
    openConfig,
    openPurge,
    findFallbackTheme,
    activateTheme,
    confirmDisableTheme,
    setTab,
    handleDeployStatusChange,
    switchToOtherTab,
  };
}
