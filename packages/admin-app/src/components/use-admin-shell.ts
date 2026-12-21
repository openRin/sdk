import {
  type AdminSidebarRenderGroup,
  adminBootstrapState,
  adminNavItems,
  buildAdminSidebarGroups,
  coreApi,
  ensureAdminPluginMetaLoaded,
  hasAdminPermission,
  hasAnyAdminPermission,
  hasLoadedModuleStates,
  isCoreAdminPluginId,
  isModuleEnabled,
  loadAdminBootstrap,
  moduleStates,
  refreshSystemNotices,
  resolveAdminPluginMeta,
  sessionState,
  topbarPublicLink,
  useAdminI18n,
} from "@openrin/admin-runtime";
import type { FeatureId, Permission } from "@openrin/contracts";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  FileText,
  Gauge,
  Globe,
  HeartHandshake,
  Image,
  type LayoutDashboard,
  MessageSquare,
  Puzzle,
  Radio,
  Server,
  Settings,
  Shield,
  Sparkles,
  Upload,
  Users,
  Webhook,
} from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { pickLocalizedText } from "../pages/resource-helpers.ts";
import { routeNavigationState } from "../router/index.ts";
import {
  clearCollapsedActiveFolders,
  isAdminFolderOpen,
  toggleAdminFolder,
} from "./admin-folder-state.ts";

const PLUGIN_ICON_MAP: Record<string, typeof LayoutDashboard> = {
  activity: Activity,
  "alert-triangle": AlertTriangle,
  bell: Bell,
  "check-circle": CheckCircle2,
  gauge: Gauge,
  radio: Radio,
  server: Server,
  shield: Shield,
  webhook: Webhook,
  sparkles: Sparkles,
  "message-square": MessageSquare,
  "heart-handshake": HeartHandshake,
  upload: Upload,
  puzzle: Puzzle,
  "file-text": FileText,
  settings: Settings,
  globe: Globe,
  users: Users,
  image: Image,
};

const SECTION_ORDER = ["overview", "content", "appearance", "system"] as const;

function resolveNavIcon(icon: unknown): typeof LayoutDashboard {
  if (typeof icon === "string") {
    return PLUGIN_ICON_MAP[icon] ?? Puzzle;
  }
  return (icon as typeof LayoutDashboard) || Puzzle;
}

export function useAdminShell() {
  const route = useRoute();
  const router = useRouter();
  const { t, tryT, tDynamic, locale, localeMenuItems, setLocale } = useAdminI18n();
  const isDark = ref(false);
  const mobileNavOpen = ref(false);
  const resourceManifests = ref<ResourceUiManifest[]>(adminBootstrapState.resourceManifests ?? []);
  const siteBrandName = ref(
    adminBootstrapState.site?.siteName || coreApi.peekSiteBootstrap()?.site.siteName || "Rin",
  );

  const user = computed(() => sessionState.user);
  const isAdminUser = computed(() => user.value?.role === "admin");

  let lastModulesSig = "";
  let resourceManifestInFlight = false;

  async function loadResourceManifests(force = false) {
    if (!sessionState.user || (resourceManifestInFlight && !force)) return;
    if (!force && adminBootstrapState.resourceManifests !== null) {
      resourceManifests.value = adminBootstrapState.resourceManifests;
      return;
    }
    resourceManifestInFlight = true;
    try {
      const res = await coreApi.getAdminResourcesManifest(force);
      resourceManifests.value = res.resources ?? [];
    } catch {
      // Ignore transient resource manifest errors
    } finally {
      resourceManifestInFlight = false;
    }
  }

  let desktopMediaQuery: MediaQueryList | null = null;

  function handleEscapeKey(event: KeyboardEvent) {
    if (event.key === "Escape" && mobileNavOpen.value) {
      mobileNavOpen.value = false;
    }
  }

  function handleMediaChange(event: MediaQueryListEvent) {
    if (event.matches) {
      mobileNavOpen.value = false;
    }
  }

  watch(
    () => route.path,
    () => {
      mobileNavOpen.value = false;
      clearCollapsedActiveFolders(navGroups.value, folderOpenState, isNavActive);
    },
  );

  watch(
    [() => route.meta.featureId, hasLoadedModuleStates],
    ([featureId, loaded]) => {
      if (loaded && typeof featureId === "string" && featureId && !isModuleEnabled(featureId)) {
        void router.replace("/");
      }
    },
    { immediate: true },
  );

  onMounted(() => {
    isDark.value = document.documentElement.classList.contains("dark");
    if (adminBootstrapState.site?.siteName) {
      siteBrandName.value = adminBootstrapState.site.siteName;
    } else if (!adminBootstrapState.loaded) {
      void loadAdminBootstrap()
        .then((res) => {
          if (res.site.siteName) siteBrandName.value = res.site.siteName;
        })
        .catch(() => {});
    }
    if (!hasLoadedModuleStates.value) {
      void coreApi.ensureModuleStates();
    }
    void loadResourceManifests();
    void ensureAdminPluginMetaLoaded();
    void refreshSystemNotices(isAdminUser.value);
    window.addEventListener("keydown", handleEscapeKey);
    desktopMediaQuery = window.matchMedia("(min-width: 768px)");
    desktopMediaQuery.addEventListener("change", handleMediaChange);
  });

  watch(
    () => adminBootstrapState.site?.siteName,
    (nextName) => {
      if (nextName) siteBrandName.value = nextName;
    },
  );

  onBeforeUnmount(() => {
    window.removeEventListener("keydown", handleEscapeKey);
    desktopMediaQuery?.removeEventListener("change", handleMediaChange);
  });

  function toggleDark() {
    isDark.value = !isDark.value;
    document.documentElement.classList.toggle("dark", isDark.value);
    try {
      localStorage.setItem("rin-theme-mode", isDark.value ? "dark" : "light");
    } catch {
      // Ignore storage errors
    }
  }

  watch(isAdminUser, (next, prev) => {
    if (next && !prev) {
      void refreshSystemNotices(true);
    }
  });
  watch(
    () => sessionState.user?.id,
    (id) => {
      if (id) void loadResourceManifests();
    },
  );
  watch(
    moduleStates,
    (next) => {
      const sig = JSON.stringify(next ?? {});
      if (sig === lastModulesSig) return;
      const hadPrev = lastModulesSig !== "";
      lastModulesSig = sig;
      if (hadPrev && sessionState.user) void loadResourceManifests(true);
    },
    { deep: true, immediate: true },
  );

  const isWideRoute = computed(() =>
    routeNavigationState.pending ? routeNavigationState.targetWide : Boolean(route.meta.wide),
  );
  const isFlushRoute = computed(() =>
    routeNavigationState.pending ? routeNavigationState.targetFlush : Boolean(route.meta.flush),
  );

  function resolveResourceLabel(r: ResourceUiManifest): string {
    const translated = tryT(`adminResource.res_${r.pluginId}_${r.id}`);
    if (translated !== undefined) return translated;
    const ext = r as ResourceUiManifest & { i18n?: Readonly<Record<string, string>> };
    return pickLocalizedText(r.label, ext.i18n, locale.value);
  }

  const pageTitle = computed(() => {
    if (!routeNavigationState.pending && route.name === "plugin-resource") {
      const matched = resourceManifests.value.find(
        (r) =>
          r.pluginId === String(route.params.pluginId) && r.id === String(route.params.resourceId),
      );
      if (matched) return resolveResourceLabel(matched);
    }
    const key = routeNavigationState.pending
      ? routeNavigationState.targetTitleKey
      : route.meta.titleKey;
    return typeof key === "string" && key ? tDynamic(key) : t("admin.dashboard");
  });

  function isNavActive(to: string): boolean {
    const currentPath = routeNavigationState.pending ? routeNavigationState.targetPath : route.path;
    return currentPath === to || (to !== "/" && currentPath.startsWith(`${to}/`));
  }

  function canAccessNavItem(item: {
    adminOnly?: boolean;
    permission?: Permission;
    anyPermissions?: readonly Permission[];
    featureId?: FeatureId;
  }): boolean {
    if (item.adminOnly && !isAdminUser.value) return false;
    if (item.permission && !hasAdminPermission(item.permission)) return false;
    if (item.anyPermissions?.length && !hasAnyAdminPermission(item.anyPermissions)) return false;
    if (item.featureId && !isModuleEnabled(item.featureId)) return false;
    return true;
  }

  const navSections = computed(() => {
    const toEntry = (item: (typeof adminNavItems.value)[number]) => ({
      id: item.id,
      to: item.to,
      label: item.labelKey ? tDynamic(item.labelKey) : (item.label ?? item.id),
      icon: resolveNavIcon(item.icon),
      adminOnly: Boolean(item.adminOnly),
      permission: item.permission,
      anyPermissions: item.anyPermissions,
      order: item.order,
      pluginId: item.pluginId,
      showProvenance:
        item.showProvenance !== undefined
          ? item.showProvenance
          : !isCoreAdminPluginId(item.pluginId),
      section: item.section ?? "content",
      ...(item.featureId ? { featureId: item.featureId as FeatureId } : {}),
    });

    const existingPluginIds = new Set<string>();
    for (const item of adminNavItems.value) {
      if (item.featureId) existingPluginIds.add(item.featureId);
      if (item.id) existingPluginIds.add(item.id);
    }
    const existingPaths = new Set(adminNavItems.value.map((item) => item.to));
    const autoResources = resourceManifests.value
      .filter((r) => {
        const targetPath = `/resources/${r.pluginId}/${r.id}`;
        return !existingPaths.has(targetPath) && !existingPluginIds.has(r.pluginId);
      })
      .map((r) => ({
        id: `resource:${r.pluginId}:${r.id}`,
        to: `/resources/${r.pluginId}/${r.id}`,
        label: resolveResourceLabel(r),
        icon: resolveNavIcon(r.icon),
        adminOnly: false,
        permission: undefined as Permission | undefined,
        anyPermissions: undefined as readonly Permission[] | undefined,
        order: r.navOrder ?? 100,
        pluginId: r.pluginId,
        showProvenance: !isCoreAdminPluginId(r.pluginId),
        featureId: r.pluginId as FeatureId,
        section: "content" as const,
      }));

    return SECTION_ORDER.flatMap((section) =>
      [
        ...adminNavItems.value
          .filter((item) => (item.section ?? "content") === section)
          .map(toEntry),
        ...autoResources.filter((item) => item.section === section),
      ].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)),
    );
  });

  const folderOpenState = reactive<Record<string, boolean>>({});

  const navGroups = computed(() =>
    buildAdminSidebarGroups(
      navSections.value.filter((item) => canAccessNavItem(item)),
      (pluginId) => !resolveAdminPluginMeta(pluginId, locale.value, tryT).builtin,
      adminBootstrapState.site?.adminMenu ?? null,
      locale.value,
      coreApi.peekSiteBootstrap()?.site?.i18n?.defaultLocale ?? "zh-CN",
    ),
  );

  function isFolderOpen(group: AdminSidebarRenderGroup<{ to: string }>): boolean {
    return isAdminFolderOpen(group, folderOpenState, isNavActive);
  }

  function toggleFolder(group: AdminSidebarRenderGroup<{ to: string }>): void {
    toggleAdminFolder(group, folderOpenState, isNavActive);
  }

  return {
    t,
    localeMenuItems,
    setLocale,
    isDark,
    mobileNavOpen,
    siteBrandName,
    user,
    isAdminUser,
    isWideRoute,
    isFlushRoute,
    pageTitle,
    topbarPublicLink,
    navSections,
    navGroups,
    isFolderOpen,
    toggleFolder,
    canAccessNavItem,
    isNavActive,
    toggleDark,
  };
}
