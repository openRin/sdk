import {
  normalizePluginTablePrefix,
  registerPrivatePluginPrefix,
} from "@openrin/server/input-provenance";
import type { WorkerAppConfig } from "../runtime-config.ts";

const registeredConfigs = new WeakSet<WorkerAppConfig>();

export function ensurePrivatePluginPrefixesRegistered(config: WorkerAppConfig): void {
  if (registeredConfigs.has(config)) return;
  registeredConfigs.add(config);
  for (const entry of config.serverPlugins) {
    if (entry.manifest.affectsPublicSite === false) {
      registerPrivatePluginPrefix(normalizePluginTablePrefix(entry.id));
    }
  }
}
