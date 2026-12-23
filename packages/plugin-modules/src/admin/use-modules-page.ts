import {
  coreApi,
  getPluginSettingsSlotId,
  setModuleStates,
  useAdminI18n,
} from "@openrin/admin-runtime";
import {
  type ModuleStateMap,
  type PluginDeployStatusDTO,
  type PluginOrphanDataDTO,
  type PluginRuntimeInfoDTO,
  resolveLocalizedMetadata,
} from "@openrin/contracts";
import { toast } from "@openrin/ui";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  isGhAppCallbackValue,
  type ModulesTab,
  resolveModulesRouteState,
} from "../plugin-deploy/helpers.ts";
import { pluginDeployApi } from "./deploy-api.ts";
import {
  buildUnifiedExtensionsList,
  countOfficialCatalogMatches,
} from "./official-catalog-helpers.ts";
import { useExtensionsCatalog } from "./use-extensions-catalog.ts";
import { useModuleActions } from "./use-module-actions.ts";
import {
  matchesPluginSearch,
  resolvePluginDisplayLabel,
  useModuleHighlight,
} from "./use-module-highlight.ts";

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
  const { highlightedPluginId } = useModuleHighlight({ route, plugins, activeTab, searchQuery });
  const openPluginSettings = (slotId: string) =>
    void router.push({ path: "/settings", query: { section: slotId } });

  const getPluginLabel = (plugin: PluginRuntimeInfoDTO): string =>
    resolvePluginDisplayLabel(plugin, locale.value, tryT);
  const getPluginDescription = (plugin: PluginRuntimeInfoDTO): string =>
    resolveLocalizedMetadata(plugin, locale.value).description;
  const matchesQuery = (plugin: PluginRuntimeInfoDTO, q: string): boolean =>
    matchesPluginSearch(plugin, q, locale.value, tryT);

  const extensions = useExtensionsCatalog({ t, locale, deployStatus, getPluginLabel });

  const builtinPlugins = computed(() => plugins.value.filter((p) => !p.community));
  const communityPlugins = computed(() => plugins.value.filter((p) => p.community));
  const installedThemes = computed(() => plugins.value.filter((p) => p.kind === "theme"));
  const themesModuleEnabled = computed(() => modules.value?.themes !== false);

  const trimmedSearch = computed(() => searchQuery.value.trim());
  const filteredPlugins = computed(() =>
    builtinPlugins.value.filter((p) => matchesQuery(p, trimmedSearch.value)),
  );
  const unifiedExtensions = computed(() =>
    buildUnifiedExtensionsList({
      allPlugins: plugins.value,
      communityPlugins: communityPlugins.value,
      catalogItems: extensions.catalogItems.value,
      deploySpecs: deployStatus.value?.plugins ?? [],
      filter: extensions.extensionFilter.value,
      searchQuery: trimmedSearch.value,
      locale: locale.value,
      matchesRuntimePlugin: matchesQuery,
    }),
  );
  const otherTabMatchCount = computed(() => {
    if (!trimmedSearch.value) return 0;
    if (activeTab.value === "builtin") {
      return (
        communityPlugins.value.filter((p) => matchesQuery(p, trimmedSearch.value)).length +
        countOfficialCatalogMatches({
          allPlugins: plugins.value,
          catalogItems: extensions.catalogItems.value,
          searchQuery: trimmedSearch.value,
          locale: locale.value,
        })
      );
    }
    return builtinPlugins.value.filter((p) => matchesQuery(p, trimmedSearch.value)).length;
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
        highlight: undefined,
        tab: next === "builtin" ? undefined : next,
      },
    });
  }

  function handleDeployStatusChange(next: PluginDeployStatusDTO): void {
    deployStatus.value = next;
  }

  watch(
    () => [route.path, route.query.tab, route.query.manage, route.query.deploy, route.query.gh_app],
    applyRouteQuery,
  );

  watch(activeTab, (next) => {
    if (next === "community" && !extensions.catalog.value && !extensions.catalogLoading.value) {
      void extensions.loadCatalog(false);
    }
  });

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
    if (activeTab.value === "community") {
      void extensions.loadCatalog(false);
    }
    await refreshAll(false);
  });

  const {
    toggleModule,
    confirmDisableModule,
    findFallbackTheme,
    activateTheme,
    confirmDisableTheme,
  } = useModuleActions({ t, modules, saving, installedThemes, getPluginLabel, refreshAll });

  const openConfig = (plugin: PluginRuntimeInfoDTO) => {
    activeConfigPlugin.value = plugin;
    configDialogOpen.value = true;
  };
  const openPurge = (id: string, name: string) => {
    activePurgeId.value = id;
    activePurgeName.value = name;
    purgeDialogOpen.value = true;
  };
  const switchToOtherTab = () => setTab(activeTab.value === "builtin" ? "community" : "builtin");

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
    highlightedPluginId,
    builtinPlugins,
    communityPlugins,
    themesModuleEnabled,
    trimmedSearch,
    filteredPlugins,
    unifiedExtensions,
    otherTabMatchCount,
    manageBadgeMeta,
    extensions,
    getPluginLabel,
    getPluginDescription,
    getPluginSettingsSlotId,
    openPluginSettings,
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
