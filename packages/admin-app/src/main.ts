import "./styles/main.less";
import {
  attachAdminRouter,
  coreApi,
  ensureAdminLocaleLoaded,
  ensureCurrentUser,
  ensureSetupStatus,
  initAdminPluginHost,
  moduleStates,
  reconcileAdminPlugins,
} from "@openrin/admin-runtime";
import type { ReconcilePluginEntry } from "@openrin/plugin-kernel";
import type { AdminPluginDefinition } from "@openrin/plugin-kernel/admin";
import { createApp } from "vue";
import App from "./App.vue";
import {
  buildChunkRecoveryUrl,
  type CreateAdminRouterOptions,
  createAdminRouter,
  DEFAULT_ADMIN_BASE,
  normalizeAdminBase,
  preloadAdminShell,
} from "./router/index.ts";

export interface RegisteredAdminPluginEntry extends ReconcilePluginEntry {
  readonly load: () => AdminPluginDefinition | Promise<AdminPluginDefinition>;
}

export interface MountAdminAppOptions {
  readonly rootSelector?: string;
  readonly base?: string;
}

export {
  buildChunkRecoveryUrl,
  type CreateAdminRouterOptions,
  createAdminRouter,
  DEFAULT_ADMIN_BASE,
  normalizeAdminBase,
};

export function mountAdminApp(
  plugins: readonly RegisteredAdminPluginEntry[],
  rootSelectorOrOptions: string | MountAdminAppOptions = "#app",
): void {
  const options: MountAdminAppOptions =
    typeof rootSelectorOrOptions === "string"
      ? { rootSelector: rootSelectorOrOptions }
      : rootSelectorOrOptions;
  const rootSelector = options.rootSelector ?? "#app";
  const base = normalizeAdminBase(options.base ?? DEFAULT_ADMIN_BASE);
  const router = createAdminRouter({ base });

  initAdminPluginHost(plugins);
  attachAdminRouter(router);

  // Kick off independent boot requests immediately in parallel with plugin/locale loading.
  const pathname = typeof window !== "undefined" ? window.location.pathname : "";
  const isAuthPage = /\/(?:login|setup)\/?$/.test(pathname);
  void ensureSetupStatus().catch(() => {});
  void ensureCurrentUser().catch(() => {});
  void coreApi.getSiteBootstrap().catch(() => {});
  if (!isAuthPage) {
    void preloadAdminShell().catch(() => {});
  }

  void Promise.all([
    reconcileAdminPlugins(moduleStates.value).catch((err) => {
      console.error("[admin] initial plugin reconcile failed:", err);
    }),
    ensureAdminLocaleLoaded().catch((err) => {
      console.error("[admin] initial locale load failed:", err);
    }),
  ]).finally(() => {
    const app = createApp(App);
    app.use(router);
    app.mount(rootSelector);
  });
}
