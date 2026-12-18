import {
  BUILTIN_FEATURE_MANIFESTS,
  type PluginRuntimeInfoDTO,
  resolveLocalizedMetadata,
} from "@openrin/contracts";
import { ref } from "vue";
import { getAdminSlotItems } from "./admin-kernel-singleton.ts";
import { apiRequest } from "./http.ts";
import { getAdminLocale } from "./i18n.ts";

export interface AdminPluginMetaInfo {
  readonly id: string;
  readonly name: string;
  readonly builtin: boolean;
  readonly version?: string;
  readonly hasSettings: boolean;
  readonly firstSettingsSlotId?: string;
}

const pluginRuntimeRecords = ref<ReadonlyMap<string, PluginRuntimeInfoDTO>>(new Map());
const hasLoadedPluginMeta = ref(false);
let pendingLoad: Promise<void> | null = null;

export function setAdminPluginRuntimeList(plugins: readonly PluginRuntimeInfoDTO[]): void {
  const next = new Map<string, PluginRuntimeInfoDTO>();
  for (const plugin of plugins) {
    next.set(plugin.id, plugin);
  }
  pluginRuntimeRecords.value = next;
  hasLoadedPluginMeta.value = true;
}

export function resetAdminPluginMeta(): void {
  pluginRuntimeRecords.value = new Map();
  hasLoadedPluginMeta.value = false;
  pendingLoad = null;
}

export async function ensureAdminPluginMetaLoaded(force = false): Promise<void> {
  if (!force && hasLoadedPluginMeta.value) return;
  if (pendingLoad) return pendingLoad;
  pendingLoad = apiRequest<{ plugins: PluginRuntimeInfoDTO[] }>("/api/v1/admin/plugins/runtime")
    .then((res) => {
      if (Array.isArray(res.plugins)) {
        setAdminPluginRuntimeList(res.plugins);
      }
    })
    .catch(() => {
      // Non-admin users or offline requests gracefully fall back to static/i18n metadata
    })
    .finally(() => {
      pendingLoad = null;
    });
  return pendingLoad;
}

export function getPluginSettingsSlotId(pluginId: string): string | undefined {
  const slots = getAdminSlotItems("settings:sections");
  return slots.find((slot) => slot.pluginId === pluginId)?.id;
}

export function resolveAdminPluginMeta(
  pluginId: string,
  locale: string = getAdminLocale(),
  tryT?: (key: string) => string | undefined,
): AdminPluginMetaInfo {
  const info = pluginRuntimeRecords.value.get(pluginId);
  const builtinManifest = BUILTIN_FEATURE_MANIFESTS.find((m) => m.id === pluginId);
  const firstSettingsSlotId = getPluginSettingsSlotId(pluginId);
  const modKey = `adminModules.mod_${pluginId.replaceAll("-", "_")}`;

  let name = pluginId;
  if (info) {
    const localized = resolveLocalizedMetadata(info, locale);
    if (localized.name !== info.name || info.community || info.kind === "theme") {
      name = localized.name;
    } else {
      name = tryT?.(modKey) ?? info.name;
    }
  } else if (builtinManifest) {
    name = tryT?.(modKey) ?? builtinManifest.name;
  } else {
    name = tryT?.(modKey) ?? pluginId;
  }

  const builtin = info
    ? !info.community
    : Boolean(builtinManifest || (tryT && tryT(modKey) !== undefined));

  return {
    id: pluginId,
    name,
    builtin,
    ...(info?.version ? { version: info.version } : {}),
    hasSettings: Boolean(firstSettingsSlotId),
    ...(firstSettingsSlotId ? { firstSettingsSlotId } : {}),
  };
}

export { hasLoadedPluginMeta, pluginRuntimeRecords };
