import type { PluginDefinition, ReconcilePluginEntry, ReconcileSnapshotEntry } from "../types.ts";
import type { Kernel } from "./kernel.ts";

export interface MountedState {
  readonly entry: ReconcilePluginEntry<unknown>;
  readonly configHash: string;
  readonly configRef: unknown;
}

export const EMPTY_CONFIG_HASH = "{}";
export const EMPTY_CONFIG_OBJ: Record<string, unknown> = Object.freeze({});

export function isEmptyPlainObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  for (const _ in value as Record<string, unknown>) {
    return false;
  }
  return true;
}

export function hashConfig(config: unknown): string {
  if (config === undefined || isEmptyPlainObject(config)) return EMPTY_CONFIG_HASH;
  return JSON.stringify(config) ?? "{}";
}

export async function disposeMountedEntry(
  kernel: Kernel,
  mounted: Map<string, MountedState>,
  id: string,
  entry: ReconcilePluginEntry<unknown>,
): Promise<void> {
  const fiber = kernel.getFiberInstance(id);
  if (fiber) {
    if (entry.onDeactivate) {
      try {
        const ctx = fiber.getContext();
        if (ctx) {
          await entry.onDeactivate(ctx);
        }
      } catch (err) {
        kernel.reportError(id, "onDeactivate", err);
      }
    }
    await fiber.dispose();
  }
  mounted.delete(id);
}

export function buildReconcilerSnapshot(
  kernel: Kernel,
  registry: ReadonlyMap<string, ReconcilePluginEntry<unknown>>,
  moduleStates: Readonly<Record<string, boolean>>,
): ReconcileSnapshotEntry[] {
  const out: ReconcileSnapshotEntry[] = [];
  for (const [id, entry] of registry) {
    const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
    const fiber = kernel.getFiber(id);
    out.push({
      id,
      enabled,
      state: !enabled ? "disabled" : (fiber?.state ?? "pending"),
      ...(fiber?.error ? { error: fiber.error.message } : {}),
      providedServices: fiber?.providedServices ?? [],
      requiredServices: fiber?.requiredServices ?? [],
      optionalServices: fiber?.optionalServices ?? [],
    });
  }
  return out;
}

export type PendingMountItem = {
  entry: ReconcilePluginEntry<unknown>;
  config: Record<string, unknown>;
  configHash: string;
};

export function collectSubsetMountTargets(
  targetIds: readonly string[],
  registry: ReadonlyMap<string, ReconcilePluginEntry<unknown>>,
  mounted: ReadonlyMap<string, MountedState>,
  moduleStates: Readonly<Record<string, boolean>>,
  pluginConfigs: Readonly<Record<string, Record<string, unknown>>>,
): PendingMountItem[] {
  const toMount: PendingMountItem[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < targetIds.length; i++) {
    const id = targetIds[i]!;
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = registry.get(id);
    if (!entry) continue;
    const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
    if (!enabled || mounted.has(id)) continue;
    const config = pluginConfigs[id] ?? (EMPTY_CONFIG_OBJ as Record<string, unknown>);
    toMount.push({ entry, config, configHash: hashConfig(config) });
  }
  return toMount;
}

export type CachedDefsMap = Map<string, PluginDefinition<unknown>>;

export async function loadAndMountPlugins(
  kernel: Kernel,
  cachedDefs: CachedDefsMap,
  mounted: Map<string, MountedState>,
  toMount: readonly PendingMountItem[],
): Promise<void> {
  if (toMount.length === 0) return;
  const needLoad = toMount.filter((item) => !cachedDefs.has(item.entry.id));
  if (needLoad.length === 1) {
    const item = needLoad[0]!;
    cachedDefs.set(item.entry.id, await item.entry.load());
  } else if (needLoad.length > 1) {
    await Promise.all(
      needLoad.map(async (item) => {
        cachedDefs.set(item.entry.id, await item.entry.load());
      }),
    );
  }
  for (let i = 0; i < toMount.length; i++) {
    const item = toMount[i]!;
    const def = cachedDefs.get(item.entry.id)!;
    mounted.set(item.entry.id, {
      entry: item.entry,
      configHash: item.configHash,
      configRef: item.config,
    });
    const pending = kernel.mountFast(item.entry.id, def, item.config);
    if (pending && typeof (pending as PromiseLike<unknown>).then === "function") await pending;
  }
}
