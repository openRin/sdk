import type { FeatureId, SupportedLocale } from "@openrin/contracts";
import {
  createKernel,
  type Disposer,
  type Kernel,
  PluginReconciler,
  type ReconcilePluginEntry,
} from "@openrin/plugin-kernel";
import type {
  AdminLocaleLoader,
  AdminNavItemDefinition,
  AdminPluginDefinition,
  AdminRegistryService,
  AdminRouteDefinition,
  AdminSlotDefinition,
  AdminSlotName,
} from "@openrin/plugin-kernel/admin";
import { type Component, computed, type Ref, ref } from "vue";
import type { RouteRecordRaw, Router } from "vue-router";
import { createAdminLocaleLoaderManager } from "./admin-locale-loaders.ts";
import { createAdminMessageStore } from "./admin-messages.ts";
import { getAdminLocale } from "./i18n.ts";

export type AvatarUploader = (file: File) => Promise<string>;

export interface AdminMediaService {
  ImagePickerDialog: Component;
}

declare module "@openrin/plugin-kernel/types" {
  interface Services {
    media: AdminMediaService;
    avatarUploader: AvatarUploader;
  }
}

export interface RegisteredAdminNavItem extends AdminNavItemDefinition {
  readonly order: number;
  readonly pluginId?: string;
}

export type AdminNavItem = RegisteredAdminNavItem;

export interface RegisteredAdminSlotItem extends AdminSlotDefinition {
  readonly order: number;
  readonly pluginId?: string;
}

export {
  adminNavItems,
  adminRootComponents,
  attachAdminRouter,
  ensureAdminPluginLocalesLoaded,
  getAdminPluginHost,
  getAdminSlotItems,
  initAdminPluginHost,
  lookupAdminPluginMessage,
  peekAdminPluginHost,
  reconcileAdminPlugins,
} from "./admin-kernel-singleton.ts";

export function createAdminPluginHost(
  entries: readonly ReconcilePluginEntry[] = [],
  initialRouter: Router | null = null,
) {
  const navMap = new Map<string, RegisteredAdminNavItem>();
  const slotsMap = new Map<string, Map<string, RegisteredAdminSlotItem>>();
  const registeredRoutes = new Map<string, RouteRecordRaw>();
  const registeredRootRoutes = new Map<string, RouteRecordRaw>();

  const navVersion = ref(0);
  const slotsVersion = ref(0);
  const messagesVersion = ref(0);
  const pendingFlushes = new Set<Ref<number>>();
  let batchDepth = 0;
  let routerRef: Router | null = initialRouter;

  const touch = (version: Ref<number>): void => {
    if (batchDepth > 0) {
      pendingFlushes.add(version);
    } else {
      version.value += 1;
    }
  };

  const flushPending = (): void => {
    for (const version of pendingFlushes) {
      version.value += 1;
    }
    pendingFlushes.clear();
  };

  const scopedRegistries = new Map<string, AdminRegistryService>();

  const registerNavItem = (item: AdminNavItemDefinition, pluginId?: string): Disposer => {
    const { pluginId: _ignored, ...cleanItem } = item as AdminNavItemDefinition & {
      pluginId?: unknown;
    };
    const record: RegisteredAdminNavItem = {
      ...cleanItem,
      order: item.order ?? 100,
      ...(pluginId !== undefined ? { pluginId } : {}),
    };
    navMap.set(record.id, record);
    touch(navVersion);
    return () => {
      if (navMap.get(record.id) === record) {
        navMap.delete(record.id);
        touch(navVersion);
      }
    };
  };

  const registerSlot = (
    slot: AdminSlotName,
    definition: AdminSlotDefinition,
    pluginId?: string,
  ): Disposer => {
    const { pluginId: _ignored, ...cleanDef } = definition as AdminSlotDefinition & {
      pluginId?: unknown;
    };
    const record: RegisteredAdminSlotItem = {
      ...cleanDef,
      order: definition.order ?? 100,
      ...(pluginId !== undefined ? { pluginId } : {}),
    };
    let slotBucket = slotsMap.get(slot);
    if (!slotBucket) {
      slotBucket = new Map();
      slotsMap.set(slot, slotBucket);
    }
    slotBucket.set(record.id, record);
    touch(slotsVersion);

    return () => {
      const cur = slotsMap.get(slot);
      if (cur?.get(record.id) === record) {
        cur.delete(record.id);
        if (cur.size === 0) slotsMap.delete(slot);
        touch(slotsVersion);
      }
    };
  };

  const createScopedAdminRegistry = (pluginId: string): AdminRegistryService => {
    const cached = scopedRegistries.get(pluginId);
    if (cached) return cached;
    const scoped: AdminRegistryService = {
      ...registry,
      addNavItem: (item) => registerNavItem(item, pluginId),
      addSlot: (slot, def) => registerSlot(slot, def, pluginId),
    };
    scopedRegistries.set(pluginId, scoped);
    return scoped;
  };

  const kernel: Kernel = createKernel({
    scopeService: (pluginId, name, impl) =>
      name === "admin" ? (createScopedAdminRegistry(pluginId) as typeof impl) : impl,
  });
  const reconciler = new PluginReconciler(kernel);
  reconciler.registerAll(entries);

  const { addMessages, lookupMessage: lookupRawMessage } = createAdminMessageStore(() =>
    touch(messagesVersion),
  );

  const localeLoaderManager = createAdminLocaleLoaderManager(addMessages, getAdminLocale);

  const registry: AdminRegistryService = {
    locale: {
      get value(): string {
        return getAdminLocale();
      },
    },
    addNavItem(item: AdminNavItemDefinition): Disposer {
      return registerNavItem(item);
    },
    addRoute(route: AdminRouteDefinition): Disposer {
      const routeName = route.name;
      const childPath = route.path.replace(/^\/+/, "");
      const rawRoute = {
        path: childPath,
        name: routeName,
        component: route.component,
        meta: { ...(route.meta ?? {}) },
      } as RouteRecordRaw;
      registeredRoutes.set(routeName, rawRoute);
      const targetRouter = routerRef;
      if (targetRouter && !targetRouter.hasRoute(routeName)) {
        targetRouter.addRoute("admin-shell", rawRoute);
      }

      return () => {
        registeredRoutes.delete(routeName);
        const activeRouter = routerRef;
        if (activeRouter?.hasRoute(routeName)) {
          activeRouter.removeRoute(routeName);
        }
      };
    },
    addRootRoute(route: AdminRouteDefinition): Disposer {
      const routeName = route.name;
      const rootPath = route.path.startsWith("/") ? route.path : `/${route.path}`;
      const rawRoute = {
        path: rootPath,
        name: routeName,
        component: route.component,
        meta: { ...(route.meta ?? {}) },
      } as RouteRecordRaw;
      registeredRootRoutes.set(routeName, rawRoute);
      const targetRouter = routerRef;
      if (targetRouter && !targetRouter.hasRoute(routeName)) {
        targetRouter.addRoute(rawRoute);
      }

      return () => {
        registeredRootRoutes.delete(routeName);
        const activeRouter = routerRef;
        if (activeRouter?.hasRoute(routeName)) {
          activeRouter.removeRoute(routeName);
        }
      };
    },
    addSlot(slot: AdminSlotName, definition: AdminSlotDefinition): Disposer {
      return registerSlot(slot, definition);
    },
    addMessages,
    addLocaleLoader(loader: AdminLocaleLoader): Disposer {
      return localeLoaderManager.addLocaleLoader(loader);
    },
  };

  kernel.provide("admin", registry);

  async function reconcile(states: Record<string, boolean>): Promise<void> {
    const nextStates = { ...states };
    batchDepth += 1;
    try {
      await reconciler.reconcile(nextStates);
    } finally {
      batchDepth -= 1;
      if (batchDepth === 0) {
        flushPending();
      }
    }

    if (batchDepth === 0) {
      const targetRouter = routerRef;
      const current = targetRouter?.currentRoute.value;
      const featureId = (current?.meta?.featureId ?? current?.params?.pluginId) as
        | FeatureId
        | undefined;
      if (targetRouter && featureId && nextStates[featureId] === false) {
        await targetRouter.replace("/");
      }
    }
  }

  return {
    kernel,
    reconciler,
    reconcile,
    attachRouter(router: Router) {
      routerRef = router;
      for (const [routeName, rawRoute] of registeredRoutes) {
        if (!router.hasRoute(routeName)) {
          router.addRoute("admin-shell", rawRoute);
        }
      }
      for (const [routeName, rawRoute] of registeredRootRoutes) {
        if (!router.hasRoute(routeName)) {
          router.addRoute(rawRoute);
        }
      }
    },
    navItems: computed(() => {
      void navVersion.value;
      return [...navMap.values()].sort((a, b) => a.order - b.order);
    }),
    getSlotItems(slot: AdminSlotName): RegisteredAdminSlotItem[] {
      void slotsVersion.value;
      const bucket = slotsMap.get(slot);
      return bucket ? [...bucket.values()].sort((a, b) => a.order - b.order) : [];
    },
    ensurePluginLocalesLoaded(locale: SupportedLocale): Promise<void> {
      return localeLoaderManager.ensureLoaded(locale);
    },
    lookupMessage(locale: SupportedLocale, key: string): string | undefined {
      void messagesVersion.value;
      return lookupRawMessage(locale, key);
    },
  };
}

export type { AdminPluginDefinition };
