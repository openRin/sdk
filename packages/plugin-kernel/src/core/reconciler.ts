import type { PluginDefinition, ReconcilePluginEntry, ReconcileSnapshotEntry } from "../types.ts";
import type { Kernel } from "./kernel.ts";
import {
  buildReconcilerSnapshot,
  collectSubsetMountTargets,
  disposeMountedEntry,
  EMPTY_CONFIG_OBJ,
  hashConfig,
  isEmptyPlainObject,
  loadAndMountPlugins,
  type MountedState,
} from "./reconciler-helpers.ts";

/**
 * Epoch-keyed incremental plugin reconciler.
 * - Warm path when `epoch === lastEpoch`: single integer compare -> O(1) immediate return.
 * - Change path: disposes only disabled/reconfigured fibers and mounts newly enabled/reconfigured ones.
 */
export class PluginReconciler {
  private readonly kernel: Kernel;
  private readonly registry = new Map<string, ReconcilePluginEntry<unknown>>();
  private readonly mounted = new Map<string, MountedState>();
  private readonly cachedDefs = new Map<string, PluginDefinition<unknown>>();
  private lastEpoch: number | undefined;
  private syncedEpoch: number | undefined;
  private lastStatesSnapshot: Record<string, boolean> | null = null;
  private lastConfigsRef: Readonly<Record<string, Record<string, unknown>>> | null = null;
  private pendingReconcile: Promise<void> | null = null;

  constructor(kernel: Kernel) {
    this.kernel = kernel;
  }

  register<TConfig = Record<string, unknown>>(entry: ReconcilePluginEntry<TConfig>): void {
    this.registry.set(entry.id, entry as ReconcilePluginEntry<unknown>);
  }

  registerAll(entries: readonly ReconcilePluginEntry<never>[]): void {
    for (const entry of entries) {
      this.register(entry);
    }
  }

  has(id: string): boolean {
    return this.registry.has(id);
  }

  getRegisteredIds(): string[] {
    return [...this.registry.keys()];
  }

  invalidateEpoch(): void {
    this.lastEpoch = undefined;
    this.syncedEpoch = undefined;
    this.lastStatesSnapshot = null;
    this.lastConfigsRef = null;
  }

  isUpToDate(epoch?: number): boolean {
    return epoch !== undefined && this.lastEpoch === epoch;
  }

  isSubsetUpToDate(targetIds: readonly string[], epoch?: number): boolean {
    if (epoch === undefined) return false;
    if (this.lastEpoch === epoch) return true;
    if (this.syncedEpoch !== epoch || !this.lastStatesSnapshot) return false;
    for (let i = 0; i < targetIds.length; i++) {
      const id = targetIds[i]!;
      const entry = this.registry.get(id);
      if (!entry) continue;
      const enabled = entry.locked
        ? true
        : (this.lastStatesSnapshot[id] ?? entry.defaultEnabled ?? true);
      if (enabled && !this.mounted.has(id)) return false;
    }
    return true;
  }

  private matchesLastStates(
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>>,
  ): boolean {
    if (!this.lastStatesSnapshot) return false;
    if (this.lastConfigsRef !== pluginConfigs) {
      if (!isEmptyPlainObject(this.lastConfigsRef) || !isEmptyPlainObject(pluginConfigs)) {
        return false;
      }
    }
    for (const [id, entry] of this.registry) {
      const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
      if (this.lastStatesSnapshot[id] !== enabled) return false;
    }
    return true;
  }

  async reconcile(
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>> = EMPTY_CONFIG_OBJ as Record<
      string,
      Record<string, unknown>
    >,
    epoch?: number,
  ): Promise<boolean> {
    if (epoch !== undefined && this.lastEpoch === epoch) {
      if (this.kernel.hasPendingTransitions()) {
        await this.kernel.flush();
      }
      return false;
    }
    if (
      epoch === undefined &&
      !this.pendingReconcile &&
      this.matchesLastStates(moduleStates, pluginConfigs)
    ) {
      if (this.kernel.hasPendingTransitions()) {
        await this.kernel.flush();
      }
      return false;
    }

    while (this.pendingReconcile) {
      await this.pendingReconcile;
      if (
        (epoch !== undefined && this.lastEpoch === epoch) ||
        this.matchesLastStates(moduleStates, pluginConfigs)
      ) {
        return false;
      }
    }

    const run = this.performReconcile(moduleStates, pluginConfigs, epoch);
    this.pendingReconcile = run;
    try {
      await run;
    } finally {
      this.pendingReconcile = null;
    }
    return true;
  }

  private async performReconcile(
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>>,
    epoch?: number,
  ): Promise<void> {
    const toMount: Array<{
      entry: ReconcilePluginEntry<unknown>;
      config: Record<string, unknown>;
      configHash: string;
    }> = [];
    const nextSnapshot: Record<string, boolean> = {};

    for (const [id, entry] of this.registry) {
      const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
      nextSnapshot[id] = enabled;
      const config = pluginConfigs[id] ?? (EMPTY_CONFIG_OBJ as Record<string, unknown>);
      const prev = this.mounted.get(id);

      if (!enabled) {
        if (prev) {
          await this.disposeEntry(id, prev.entry);
        }
        continue;
      }

      if (!prev) {
        toMount.push({ entry, config, configHash: hashConfig(config) });
      } else if (prev.configRef !== config) {
        const configHash = hashConfig(config);
        if (prev.configHash !== configHash) {
          await this.disposeEntry(id, prev.entry);
          toMount.push({ entry, config, configHash });
        } else {
          this.mounted.set(id, { entry: prev.entry, configHash, configRef: config });
        }
      }
    }

    await this.loadAndMount(toMount);

    if (this.kernel.hasPendingTransitions()) {
      await this.kernel.flush();
    }

    this.lastStatesSnapshot = nextSnapshot;
    this.lastConfigsRef = pluginConfigs;
    if (epoch !== undefined) {
      this.lastEpoch = epoch;
      this.syncedEpoch = epoch;
    }
  }

  private async loadAndMount(
    toMount: readonly {
      entry: ReconcilePluginEntry<unknown>;
      config: Record<string, unknown>;
      configHash: string;
    }[],
  ): Promise<void> {
    await loadAndMountPlugins(this.kernel, this.cachedDefs, this.mounted, toMount);
  }

  async reconcileSubset(
    targetIds: readonly string[],
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>> = EMPTY_CONFIG_OBJ as Record<
      string,
      Record<string, unknown>
    >,
    epoch?: number,
  ): Promise<boolean> {
    while (this.pendingReconcile) {
      await this.pendingReconcile;
    }
    if (this.isSubsetUpToDate(targetIds, epoch)) {
      if (this.kernel.hasPendingTransitions()) {
        await this.kernel.flush();
      }
      return false;
    }

    const run = this.performSubsetReconcile(targetIds, moduleStates, pluginConfigs, epoch);
    this.pendingReconcile = run;
    try {
      await run;
    } finally {
      this.pendingReconcile = null;
    }
    return true;
  }

  private async performSubsetReconcile(
    targetIds: readonly string[],
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>>,
    epoch?: number,
  ): Promise<void> {
    const epochChanged =
      epoch === undefined || (epoch !== this.syncedEpoch && epoch !== this.lastEpoch);
    if (epochChanged) {
      const nextSnapshot: Record<string, boolean> = {};
      for (const [id, entry] of this.registry) {
        const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
        nextSnapshot[id] = enabled;
        const prev = this.mounted.get(id);
        if (!prev) continue;
        if (!enabled) {
          await this.disposeEntry(id, prev.entry);
          continue;
        }
        const config = pluginConfigs[id] ?? (EMPTY_CONFIG_OBJ as Record<string, unknown>);
        if (prev.configRef !== config) {
          const configHash = hashConfig(config);
          if (prev.configHash !== configHash) {
            await this.disposeEntry(id, prev.entry);
          } else {
            this.mounted.set(id, { entry: prev.entry, configHash, configRef: config });
          }
        }
      }
      this.lastStatesSnapshot = nextSnapshot;
      this.lastConfigsRef = pluginConfigs;
      if (epoch !== undefined) {
        this.syncedEpoch = epoch;
        if (this.lastEpoch !== epoch) {
          this.lastEpoch = undefined;
        }
      }
    }

    const toMount = collectSubsetMountTargets(
      targetIds,
      this.registry,
      this.mounted,
      moduleStates,
      pluginConfigs,
    );

    await this.loadAndMount(toMount);

    if (this.kernel.hasPendingTransitions()) {
      await this.kernel.flush();
    }
  }

  private async disposeEntry(id: string, entry: ReconcilePluginEntry<unknown>): Promise<void> {
    await disposeMountedEntry(this.kernel, this.mounted, id, entry);
  }

  snapshot(moduleStates: Readonly<Record<string, boolean>>): ReconcileSnapshotEntry[] {
    return buildReconcilerSnapshot(this.kernel, this.registry, moduleStates);
  }
}
