import "./styles/main.less";
import {
  attachAdminRouter,
  initAdminPluginHost,
  moduleStates,
  reconcileAdminPlugins,
} from "@openrin/admin-runtime";
import type { ReconcilePluginEntry } from "@openrin/plugin-kernel";
import type { AdminPluginDefinition } from "@openrin/plugin-kernel/admin";
import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router/index.ts";

export interface RegisteredAdminPluginEntry extends ReconcilePluginEntry {
  readonly load: () => AdminPluginDefinition | Promise<AdminPluginDefinition>;
}

export function mountAdminApp(
  plugins: readonly RegisteredAdminPluginEntry[],
  rootSelector = "#app",
): void {
  initAdminPluginHost(plugins);
  attachAdminRouter(router);
  void reconcileAdminPlugins(moduleStates.value)
    .catch((err) => {
      console.error("[admin] initial plugin reconcile failed:", err);
    })
    .finally(() => {
      const app = createApp(App);
      app.use(router);
      app.mount(rootSelector);
    });
}
