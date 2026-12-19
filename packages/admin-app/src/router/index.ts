import {
  coreApi,
  ensureCurrentUser,
  ensureSetupStatus,
  hasAdminPermission,
  hasAnyAdminPermission,
  hasLoadedModuleStates,
  isModuleEnabled,
  loadAdminBootstrap,
  sessionState,
} from "@openrin/admin-runtime";
import type { Permission } from "@openrin/contracts";
import { reactive } from "vue";
import { createRouter, createWebHistory, type Router, type RouterHistory } from "vue-router";

let adminShellPromise: Promise<typeof import("../components/AdminShell.vue")> | null = null;

export function preloadAdminShell(): Promise<typeof import("../components/AdminShell.vue")> {
  if (!adminShellPromise) {
    adminShellPromise = import("../components/AdminShell.vue");
  }
  return adminShellPromise;
}

const AdminShell = () => preloadAdminShell();

export type RouteSkeletonVariant = "list" | "grid" | "dashboard" | "form" | "editor" | "inline";

export const DEFAULT_ADMIN_BASE = "/admin/";

export interface CreateAdminRouterOptions {
  readonly base?: string;
  readonly history?: RouterHistory;
}

export const routeNavigationState = reactive({
  pending: false,
  targetPath: "",
  targetTitleKey: "",
  targetWide: false,
  targetFlush: false,
  targetSkeleton: "list" as RouteSkeletonVariant,
});

export function normalizeAdminBase(base?: string): string {
  const trimmed = base?.trim();
  if (!trimmed) return DEFAULT_ADMIN_BASE;
  const stripped = trimmed.replace(/^\/+|\/+$/g, "");
  return stripped ? `/${stripped}/` : "/";
}

export function buildChunkRecoveryUrl(base: string, fullPath: string): string {
  const prefix = normalizeAdminBase(base).replace(/\/+$/, "");
  const cleanPath = fullPath.startsWith("/") ? fullPath : `/${fullPath}`;
  return `${prefix}${cleanPath}` || "/";
}

const CHUNK_RELOAD_KEY = "rin:admin-chunk-reload";

function isChunkLoadError(err: unknown): boolean {
  const message =
    err instanceof Error ? `${err.name}: ${err.message}` : typeof err === "string" ? err : "";
  return (
    message.includes("Failed to fetch dynamically imported module") ||
    message.includes("Importing a module script failed") ||
    message.includes("error loading dynamically imported module") ||
    message.includes("Unable to preload CSS") ||
    message.includes("ChunkLoadError")
  );
}

function recoverFromStaleChunk(fullPath: string, base: string): void {
  const targetUrl = buildChunkRecoveryUrl(base, fullPath);
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { url?: string; at?: number };
      if (
        parsed.url === targetUrl &&
        typeof parsed.at === "number" &&
        Date.now() - parsed.at < 15_000
      ) {
        return;
      }
    }
    window.sessionStorage.setItem(
      CHUNK_RELOAD_KEY,
      JSON.stringify({ url: targetUrl, at: Date.now() }),
    );
  } catch {
    // Proceed even if sessionStorage is unavailable
  }
  window.location.assign(targetUrl);
}

let activePreloadErrorHandler: ((event: Event) => void) | null = null;

export function createAdminRouter(options?: CreateAdminRouterOptions): Router {
  const base = normalizeAdminBase(options?.base ?? DEFAULT_ADMIN_BASE);
  const router = createRouter({
    history: options?.history ?? createWebHistory(base),
    routes: [
      {
        path: "/",
        name: "admin-shell",
        component: AdminShell,
        meta: { requiresAuth: true },
        children: [
          {
            path: "resources/:pluginId/:resourceId",
            name: "plugin-resource",
            component: () => import("../pages/ResourcePage.vue"),
            meta: { skeleton: "list" },
          },
        ],
      },
      {
        path: "/:pathMatch(.*)*",
        name: "admin-fallback",
        component: AdminShell,
        meta: { requiresAuth: true },
      },
    ],
  });

  router.beforeEach(async (to, from) => {
    const isSamePath = from.matched.length > 0 && to.path === from.path;
    if (!isSamePath) {
      routeNavigationState.pending = true;
      routeNavigationState.targetPath = to.path;
      routeNavigationState.targetTitleKey =
        typeof to.meta.titleKey === "string" ? to.meta.titleKey : "";
      routeNavigationState.targetWide = Boolean(to.meta.wide);
      routeNavigationState.targetFlush = Boolean(to.meta.flush);
      routeNavigationState.targetSkeleton =
        (to.meta.skeleton as RouteSkeletonVariant | undefined) ?? "list";
    }

    const needsAuth = to.matched.some((record) => record.meta.requiresAuth);
    let user: Awaited<ReturnType<typeof ensureCurrentUser>> | null = null;

    if (needsAuth) {
      if (sessionState.initialized === null || !sessionState.userChecked) {
        await loadAdminBootstrap().catch(() => {});
      }
      const [setupResult, userResult] = await Promise.allSettled([
        ensureSetupStatus(),
        ensureCurrentUser(),
      ]);
      if (setupResult.status === "fulfilled") {
        if (!setupResult.value) {
          return to.path === "/setup" ? true : "/setup";
        }
        if (to.path === "/setup") {
          return "/login";
        }
      }
      user = userResult.status === "fulfilled" ? userResult.value : null;
      if (!user) {
        return "/login";
      }
    } else {
      try {
        if (sessionState.initialized === null) {
          await loadAdminBootstrap().catch(() => {});
        }
        const initialized = await ensureSetupStatus();
        if (!initialized) {
          return to.path === "/setup" ? true : "/setup";
        }
        if (to.path === "/setup") {
          return "/login";
        }
      } catch {
        // Allow navigation when status check fails transiently
      }
    }

    if (needsAuth && user) {
      if (!hasLoadedModuleStates.value) {
        await coreApi.ensureModuleStates().catch(() => {});
      }
      if (to.name === "admin-fallback") {
        const resolved = router.resolve(to.fullPath);
        if (resolved.name && resolved.name !== "admin-fallback") {
          return to.fullPath;
        }
        return "/";
      }
      if (to.matched.some((record) => record.meta.adminOnly) && user.role !== "admin") {
        return "/";
      }
      for (const record of to.matched) {
        const requiredPermission = record.meta.permission;
        if (
          typeof requiredPermission === "string" &&
          requiredPermission &&
          !hasAdminPermission(requiredPermission as Permission)
        ) {
          return "/";
        }
        const anyPermissions = record.meta.anyPermissions;
        if (
          Array.isArray(anyPermissions) &&
          anyPermissions.length > 0 &&
          !hasAnyAdminPermission(anyPermissions as readonly Permission[])
        ) {
          return "/";
        }
      }
    }

    const featureId = to.meta.featureId ?? to.params.pluginId;
    if (typeof featureId === "string" && featureId) {
      if (hasLoadedModuleStates.value) {
        if (!isModuleEnabled(featureId)) {
          return "/";
        }
      } else {
        void coreApi.ensureModuleStates().catch(() => {});
      }
    }

    return true;
  });

  router.afterEach(() => {
    routeNavigationState.pending = false;
  });

  router.onError((error, to) => {
    routeNavigationState.pending = false;
    if (isChunkLoadError(error)) {
      recoverFromStaleChunk(to.fullPath, base);
    }
  });

  if (typeof window !== "undefined") {
    if (activePreloadErrorHandler) {
      window.removeEventListener("vite:preloadError", activePreloadErrorHandler);
    }
    activePreloadErrorHandler = (event: Event) => {
      event.preventDefault();
      recoverFromStaleChunk(router.currentRoute.value.fullPath, base);
    };
    window.addEventListener("vite:preloadError", activePreloadErrorHandler);
  }

  return router;
}
