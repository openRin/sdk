import {
  type AdminTranslateFn,
  checkPendingMigrations,
  coreApi,
  setModuleStates,
  toastApiError,
} from "@openrin/admin-runtime";
import type { ModuleStateMap, PluginRuntimeInfoDTO } from "@openrin/contracts";
import { confirmDialog, toast } from "@openrin/ui";
import type { Ref } from "vue";

export function useModuleActions(deps: {
  t: AdminTranslateFn;
  modules: Ref<ModuleStateMap | null>;
  saving: Ref<boolean>;
  installedThemes: Ref<PluginRuntimeInfoDTO[]>;
  getPluginLabel: (plugin: PluginRuntimeInfoDTO) => string;
  refreshAll: (force?: boolean) => Promise<void>;
}) {
  async function toggleModule(id: string) {
    if (!deps.modules.value) return;
    deps.saving.value = true;
    const nextEnabled = !deps.modules.value[id];
    const next = { ...deps.modules.value, [id]: nextEnabled };
    try {
      await coreApi.updateModules({ modules: { [id]: nextEnabled } });
      deps.modules.value = next;
      setModuleStates(next);
      await deps.refreshAll(true);
      void checkPendingMigrations(true);
      toast.success(deps.t("adminModules.saved"));
    } catch (err) {
      toastApiError(err, deps.t("common.error"));
    } finally {
      deps.saving.value = false;
    }
  }

  async function confirmDisableModule(plugin: PluginRuntimeInfoDTO) {
    const ok = await confirmDialog({
      title: deps.t("adminConfirm.disableModuleTitle"),
      description: deps.t("adminConfirm.disableModuleDesc", { name: deps.getPluginLabel(plugin) }),
      confirmLabel: deps.t("common.disable"),
      cancelLabel: deps.t("common.cancel"),
      tone: "danger",
    });
    if (ok) await toggleModule(plugin.id);
  }

  const findFallbackTheme = (plugin: PluginRuntimeInfoDTO): PluginRuntimeInfoDTO | null =>
    deps.installedThemes.value.find((item) => item.id !== plugin.id) ?? null;

  async function runThemeAction(nextThemeId: string, successMessage: string) {
    deps.saving.value = true;
    try {
      await coreApi.updateTheme({ activeThemeId: nextThemeId });
      await deps.refreshAll(true);
      toast.success(successMessage);
    } catch (err) {
      toastApiError(err, deps.t("common.error"));
    } finally {
      deps.saving.value = false;
    }
  }

  const activateTheme = (plugin: PluginRuntimeInfoDTO) =>
    runThemeAction(
      plugin.id,
      deps.t("adminModules.themeActivated", { name: deps.getPluginLabel(plugin) }),
    );

  async function confirmDisableTheme(plugin: PluginRuntimeInfoDTO) {
    const fallback = findFallbackTheme(plugin);
    if (!fallback) return;
    const ok = await confirmDialog({
      title: deps.t("adminConfirm.disableThemeTitle"),
      description: deps.t("adminConfirm.disableThemeDesc", {
        name: deps.getPluginLabel(plugin),
        fallback: deps.getPluginLabel(fallback),
      }),
      confirmLabel: deps.t("common.disable"),
      cancelLabel: deps.t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    await runThemeAction(
      fallback.id,
      deps.t("adminModules.themeDisabled", {
        name: deps.getPluginLabel(plugin),
        fallback: deps.getPluginLabel(fallback),
      }),
    );
  }

  return {
    toggleModule,
    confirmDisableModule,
    findFallbackTheme,
    activateTheme,
    confirmDisableTheme,
  };
}
