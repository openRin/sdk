import type { PluginRuntimeInfoDTO } from "@openrin/contracts";
import { resolveLocalizedMetadata } from "@openrin/contracts";
import { nextTick, onBeforeUnmount, type Ref, ref, watch } from "vue";
import type { RouteLocationNormalizedLoaded } from "vue-router";
import type { ModulesTab } from "../plugin-deploy/helpers.ts";

export function resolvePluginDisplayLabel(
  plugin: PluginRuntimeInfoDTO,
  locale: string,
  tryT: (key: string) => string | undefined,
): string {
  const resolved = resolveLocalizedMetadata(plugin, locale);
  if (resolved.name !== plugin.name) return resolved.name;
  if (plugin.community || plugin.kind === "theme") return plugin.name;
  return tryT(`adminModules.mod_${plugin.id.replaceAll("-", "_")}`) ?? plugin.name;
}

export function matchesPluginSearch(
  plugin: PluginRuntimeInfoDTO,
  q: string,
  locale: string,
  tryT: (key: string) => string | undefined,
): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  const label = resolvePluginDisplayLabel(plugin, locale, tryT);
  const desc = resolveLocalizedMetadata(plugin, locale).description;
  return [
    plugin.id,
    plugin.name,
    label,
    desc,
    ...plugin.providedServices,
    ...plugin.requiredServices,
  ].some((item) => item.toLowerCase().includes(needle));
}

function readQueryHighlight(route: RouteLocationNormalizedLoaded): string {
  const raw = route.query.highlight;
  if (typeof raw === "string") return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0].trim();
  return "";
}

export function useModuleHighlight(options: {
  route: RouteLocationNormalizedLoaded;
  plugins: Ref<PluginRuntimeInfoDTO[]>;
  activeTab: Ref<ModulesTab>;
  searchQuery: Ref<string>;
}) {
  const highlightedPluginId = ref<string | null>(null);
  let clearTimer: ReturnType<typeof setTimeout> | null = null;
  let lastHandledKey = "";

  function clearHighlightTimer() {
    if (clearTimer !== null) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }
  }

  async function applyHighlight() {
    const targetId = readQueryHighlight(options.route);
    if (!targetId) {
      lastHandledKey = "";
      return;
    }
    const target = options.plugins.value.find((p) => p.id === targetId);
    if (!target) return;

    const handleKey = `${options.route.fullPath}|${target.id}`;
    if (lastHandledKey === handleKey) return;
    lastHandledKey = handleKey;

    options.searchQuery.value = "";
    options.activeTab.value = target.community ? "community" : "builtin";

    await nextTick();
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(target.id)
        : target.id.replace(/["\\]/g, "\\$&");
    const el = document.querySelector(`[data-plugin-id="${escaped}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    clearHighlightTimer();
    highlightedPluginId.value = target.id;
    clearTimer = setTimeout(() => {
      highlightedPluginId.value = null;
      clearTimer = null;
    }, 2500);
  }

  watch(
    [() => options.route.query.highlight, options.plugins],
    () => {
      void applyHighlight();
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    clearHighlightTimer();
  });

  return { highlightedPluginId };
}
