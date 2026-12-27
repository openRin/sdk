import type { FeatureManifest } from "@openrin/contracts";
import {
  isMissingTableError,
  parseLockedModuleIds,
  resolveBundledModuleStates,
  SETTING_KEYS,
} from "@openrin/core";
import type { BundledMigration } from "@openrin/db/migrations";
import type { ReconcilePluginEntry } from "@openrin/plugin-kernel";
import type { PluginConfigSchema } from "@openrin/plugin-kernel/schema";
import type { PluginMigration, ServerPluginDefinition } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "../env.ts";
import { isD1ReadOnlyOrQuotaError } from "../infra/errors.ts";
import {
  type CachedReconcileSnapshot,
  getIsolateCache,
  invalidateIsolateCache,
  type PluginSnapshotSlot,
} from "../infra/isolate-cache.ts";
import type { ServerPluginHost } from "./plugin-host.ts";
import type { Router } from "./router.ts";

export interface AotPluginDispatch {
  readonly resolveRoutePluginIds: (path: string) => readonly string[];
  readonly eventSubscribers: Readonly<Record<string, readonly string[]>>;
  readonly cronPluginIds: readonly string[];
  readonly queuePluginIds: readonly string[];
  readonly emailPluginIds?: readonly string[];
  readonly alwaysActivePluginIds?: readonly string[];
  readonly isPublicReadPath?: (path: string) => boolean;
}

export interface RegisteredServerPluginEntry extends ReconcilePluginEntry {
  readonly manifest: FeatureManifest;
  readonly load: () => ServerPluginDefinition | Promise<ServerPluginDefinition>;
  readonly loadConfigSchema?: () => PluginConfigSchema | Promise<PluginConfigSchema>;
  readonly migrations?: readonly PluginMigration[];
  readonly loadMigrations?: () => readonly PluginMigration[] | Promise<readonly PluginMigration[]>;
}

const SNAPSHOT_TTL_MS = 30_000;

export function invalidateServerPluginSnapshot(d1?: D1Database): void {
  if (d1) {
    delete getIsolateCache(d1).pluginSnapshot;
    return;
  }
  invalidateIsolateCache();
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalizeJsonValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function computeSnapshotFingerprint(
  epoch: number,
  states: Readonly<Record<string, boolean>>,
  configs: Readonly<Record<string, Record<string, unknown>>>,
): string {
  const statesPart = Object.keys(states)
    .sort()
    .map((key) => `${key}:${states[key] ? 1 : 0}`)
    .join(",");
  const hasConfigs = Object.keys(configs).length > 0;
  const configsPart = hasConfigs ? JSON.stringify(canonicalizeJsonValue(configs)) : "";
  return `${epoch}|${statesPart}|${configsPart}`;
}

export function buildSnapshotFromSettingsMap(
  manifests: readonly FeatureManifest[],
  byKey: ReadonlyMap<string, string>,
  forcedRawEnv?: string,
): CachedReconcileSnapshot {
  const lockedSet = parseLockedModuleIds(forcedRawEnv, manifests);
  let overrides: Partial<Record<string, boolean>> = {};
  let configs: Record<string, Record<string, unknown>> = {};
  let epoch = 1;
  try {
    const rawStates = byKey.get(SETTING_KEYS.MODULES_STATES);
    if (rawStates) {
      const parsed = JSON.parse(rawStates);
      if (parsed && typeof parsed === "object") {
        overrides = parsed as Partial<Record<string, boolean>>;
      }
    }
    const rawConfigs = byKey.get(SETTING_KEYS.PLUGIN_CONFIGS);
    if (rawConfigs) {
      const parsed = JSON.parse(rawConfigs);
      if (parsed && typeof parsed === "object") {
        configs = parsed as Record<string, Record<string, unknown>>;
      }
    }
    const rawEpoch = byKey.get(SETTING_KEYS.CACHE_EPOCH);
    if (rawEpoch !== undefined) {
      const parsed = JSON.parse(rawEpoch);
      if (Number.isFinite(Number(parsed))) epoch = Number(parsed);
    }
  } catch {
    // Ignore malformed JSON row
  }
  const states = resolveBundledModuleStates(overrides, manifests, lockedSet);
  return {
    states,
    configs,
    epoch,
    fingerprint: computeSnapshotFingerprint(epoch, states, configs),
    expiresAt: Date.now() + SNAPSHOT_TTL_MS,
  };
}

export function primePluginSnapshotSlot(
  cacheKey: D1Database,
  forcedEnv: string | undefined,
  manifests: readonly FeatureManifest[],
  byKey: ReadonlyMap<string, string>,
): Record<string, Record<string, unknown>> | null {
  const bucket = getIsolateCache(cacheKey);
  const current = bucket.pluginSnapshot;
  if (
    current &&
    current.forcedEnv === forcedEnv &&
    current.value &&
    current.value.expiresAt > Date.now()
  ) {
    return null;
  }
  const snap = buildSnapshotFromSettingsMap(manifests, byKey, forcedEnv);
  bucket.pluginSnapshot = { forcedEnv, value: snap };
  return snap.configs;
}

export async function readServerPluginSnapshot(
  db: D1Database,
  manifests: readonly FeatureManifest[],
  forcedRawEnv?: string,
  fallback?: CachedReconcileSnapshot,
): Promise<CachedReconcileSnapshot> {
  const lockedSet = parseLockedModuleIds(forcedRawEnv, manifests);
  let overrides: Partial<Record<string, boolean>> = {};
  let configs: Record<string, Record<string, unknown>> = {};
  let epoch = 1;

  try {
    const res = await db
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?)")
      .bind(SETTING_KEYS.MODULES_STATES, SETTING_KEYS.PLUGIN_CONFIGS, SETTING_KEYS.CACHE_EPOCH)
      .all<{ key: string; value_json: string }>();

    for (const row of res.results ?? []) {
      try {
        const parsed = JSON.parse(row.value_json);
        if (row.key === SETTING_KEYS.MODULES_STATES && parsed && typeof parsed === "object") {
          overrides = parsed as Partial<Record<string, boolean>>;
        } else if (
          row.key === SETTING_KEYS.PLUGIN_CONFIGS &&
          parsed &&
          typeof parsed === "object"
        ) {
          configs = parsed as Record<string, Record<string, unknown>>;
        } else if (row.key === SETTING_KEYS.CACHE_EPOCH && Number.isFinite(Number(parsed))) {
          epoch = Number(parsed);
        }
      } catch {
        // Ignore malformed JSON row
      }
    }
  } catch (err) {
    if (isD1ReadOnlyOrQuotaError(err)) {
      console.error(
        "[plugin-host] Falling back to cached/default plugin snapshot due to D1 quota/readonly error:",
        err,
      );
      const cached = fallback ?? getIsolateCache(db).pluginSnapshot?.value;
      if (cached) {
        return { ...cached, expiresAt: Date.now() + SNAPSHOT_TTL_MS };
      }
    } else if (!isMissingTableError(err)) {
      throw err;
    }
    // Uninitialized DB (before migrations) or D1 quota/readonly error uses default states cleanly
  }

  const states = resolveBundledModuleStates(overrides, manifests, lockedSet);
  return {
    states,
    configs,
    epoch,
    fingerprint: computeSnapshotFingerprint(epoch, states, configs),
    expiresAt: Date.now() + SNAPSHOT_TTL_MS,
  };
}

export async function getOrLoadServerPluginSnapshot(
  env: RinEnv,
  db: D1Database,
  cacheKey: D1Database,
  manifests: readonly FeatureManifest[],
): Promise<CachedReconcileSnapshot> {
  const now = Date.now();
  const forcedEnv = env.RIN_FORCE_PLUGINS;
  const bucket = getIsolateCache(cacheKey);
  const current = bucket.pluginSnapshot;

  if (current && current.forcedEnv === forcedEnv) {
    if (current.value && current.value.expiresAt > now) return current.value;
    if (current.pending) return current.pending;
  }

  const staleCached = current && current.forcedEnv === forcedEnv ? current.value : undefined;
  const slot: PluginSnapshotSlot = { forcedEnv };
  const pending = readServerPluginSnapshot(db, manifests, forcedEnv, staleCached).then(
    (snap) => {
      if (bucket.pluginSnapshot === slot) {
        slot.value = snap;
        slot.pending = undefined;
        return snap;
      }
      const newer = bucket.pluginSnapshot;
      if (newer && newer.forcedEnv === forcedEnv) {
        if (newer.value && newer.value.expiresAt > Date.now()) return newer.value;
        if (newer.pending) return newer.pending;
      }
      return snap;
    },
    (err) => {
      if (bucket.pluginSnapshot === slot) {
        delete bucket.pluginSnapshot;
      }
      throw err;
    },
  );
  slot.pending = pending;
  bucket.pluginSnapshot = slot;
  return pending;
}

export async function resolveEntryMigrations(
  entry: RegisteredServerPluginEntry,
): Promise<readonly PluginMigration[]> {
  if (entry.migrations) return entry.migrations;
  if (entry.loadMigrations) return await entry.loadMigrations();
  return [];
}

function toBundledMigrations(
  pluginId: string,
  migrations: readonly PluginMigration[],
): BundledMigration[] {
  return migrations.map((mig) => ({
    name: `plugin:${pluginId}:${mig.name}`,
    sql: mig.sql,
    pluginId,
    ownedTables: mig.ownedTables,
  }));
}

export function collectPluginMigrations(
  entries: Iterable<RegisteredServerPluginEntry>,
): BundledMigration[] {
  const out: BundledMigration[] = [];
  for (const entry of entries) {
    if (entry.migrations?.length) {
      out.push(...toBundledMigrations(entry.id, entry.migrations));
    }
  }
  return out;
}

export async function collectPluginMigrationsAsync(
  entries: Iterable<RegisteredServerPluginEntry>,
): Promise<BundledMigration[]> {
  const list = [...entries];
  const batches = await Promise.all(
    list.map(async (entry) => {
      const migrations = await resolveEntryMigrations(entry);
      return migrations.length > 0 ? toBundledMigrations(entry.id, migrations) : [];
    }),
  );
  return batches.flat();
}

export function extractMigrationPluginId(
  migration: Pick<BundledMigration, "name" | "pluginId">,
): string | null {
  if (migration.pluginId) return migration.pluginId;
  if (migration.name.startsWith("plugin:")) {
    const rest = migration.name.slice("plugin:".length);
    const sep = rest.indexOf(":");
    if (sep > 0) return rest.slice(0, sep);
  }
  return null;
}

export function filterEnabledPluginMigrations(
  migrations: readonly BundledMigration[],
  states: Readonly<Record<string, boolean | undefined>>,
): BundledMigration[] {
  return migrations.filter((migration) => {
    const pluginId = extractMigrationPluginId(migration);
    if (!pluginId) return true;
    return states[pluginId] === true;
  });
}

export function resolveEventSubscriberIds(
  aotDispatch: AotPluginDispatch,
  event: string,
): string[] | null {
  const eventSubs = aotDispatch.eventSubscribers[event];
  const alwaysSubs = aotDispatch.alwaysActivePluginIds;
  if (eventSubs?.length && alwaysSubs?.length) return [...eventSubs, ...alwaysSubs];
  if (eventSubs?.length) return [...eventSubs];
  if (alwaysSubs?.length) return [...alwaysSubs];
  return null;
}

const MAX_ERROR_CAUSE_DEPTH = 2;

function formatHostHandlerError(err: unknown, depth = 0): string {
  if (!(err instanceof Error)) return String(err);
  const header = err.message ? `${err.name}: ${err.message}` : err.name;
  const stack = err.stack?.replace(/^\n+/, "").trimEnd();
  const base = !stack || stack.startsWith(header) ? stack || header : `${header}\n${stack}`;
  if (err.cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH) {
    return `${base}\nCaused by: ${formatHostHandlerError(err.cause, depth + 1)}`;
  }
  return base;
}

export async function runHostHandlers<T>(
  handlers: ReadonlyMap<string, (ctx: T) => Promise<void> | void>,
  ctx: T,
  kind: string,
): Promise<number> {
  for (const [id, handler] of handlers) {
    try {
      await handler(ctx);
    } catch (err) {
      console.error(`[plugin:${id}] ${kind} handler error: ${formatHostHandlerError(err)}`);
    }
  }
  return handlers.size;
}

const appHosts = new WeakMap<Router<ServerEnv>, ServerPluginHost>();

export function getHostForApp(app: Router<ServerEnv>): ServerPluginHost | undefined {
  return appHosts.get(app);
}

export function attachHostToApp(app: Router<ServerEnv>, host: ServerPluginHost): void {
  appHosts.set(app, host);
}
