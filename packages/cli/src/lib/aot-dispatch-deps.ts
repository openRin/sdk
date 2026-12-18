import type { PluginCodegenEntry } from "./plugins-codegen.ts";

export interface ServiceDependencyGraph {
  getClosureIds: (pluginId: string) => readonly string[];
  getClosureMask: (pluginId: string) => bigint;
}

export function buildServiceDependencyGraph(
  pluginEntries: readonly PluginCodegenEntry[],
  bitById: ReadonlyMap<string, bigint>,
): ServiceDependencyGraph {
  const providersByService = new Map<string, string[]>();
  const requiresByPlugin = new Map<string, readonly string[]>();

  for (const entry of pluginEntries) {
    if (!entry.serverImport) continue;
    const id = entry.manifest.id;
    const caps = entry.manifest.serverCapabilities;
    if (!caps) continue;
    for (const svc of caps.providesServices ?? []) {
      const list = providersByService.get(svc) ?? [];
      list.push(id);
      providersByService.set(svc, list);
    }
    if (caps.requiresServices?.length) {
      requiresByPlugin.set(id, caps.requiresServices);
    }
  }

  const closureCache = new Map<string, readonly string[]>();

  const getClosureIds = (pluginId: string): readonly string[] => {
    const cached = closureCache.get(pluginId);
    if (cached) return cached;
    const visited = new Set<string>([pluginId]);
    const queue: string[] = [pluginId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const reqSvc of requiresByPlugin.get(current) ?? []) {
        for (const providerId of providersByService.get(reqSvc) ?? []) {
          if (!visited.has(providerId)) {
            visited.add(providerId);
            queue.push(providerId);
          }
        }
      }
    }
    const ordered = [...visited].sort();
    closureCache.set(pluginId, ordered);
    return ordered;
  };

  const getClosureMask = (pluginId: string): bigint => {
    let mask = 0n;
    for (const id of getClosureIds(pluginId)) {
      const bit = bitById.get(id);
      if (bit) mask |= bit;
    }
    return mask;
  };

  return { getClosureIds, getClosureMask };
}
