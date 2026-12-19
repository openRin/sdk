import type { PluginOrphanDataDTO, PluginPurgeResultDTO } from "@openrin/contracts";
import {
  parseLockedModuleIds,
  resolveModuleStates,
  SETTING_KEYS,
  upsertSiteSettingsWithEpochBump,
} from "@openrin/core";
import {
  createPluginKvStore,
  inspectPluginData,
  listAllOwnedPluginTables,
  listOrphanedPluginIds,
  purgePluginStorage,
} from "@openrin/db";
import { invalidateTableOwnershipCache } from "@openrin/edge-core/drivers";
import type { RinEnv } from "../env.ts";
import { invalidateServerPluginSnapshot, type ServerPluginHost } from "../host/plugin-host.ts";
import { AppError } from "../infra/errors.ts";
import { safeJsonParse } from "../infra/utils.ts";

export async function readPluginConfigsMap(
  db: D1Database,
): Promise<Record<string, Record<string, unknown>>> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.PLUGIN_CONFIGS)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return {};
    const parsed = safeJsonParse<unknown>(row.value_json, {});
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, Record<string, unknown>>)
      : {};
  } catch {
    return {};
  }
}

export async function readModuleOverrides(
  db: D1Database,
): Promise<Partial<Record<string, boolean>>> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.MODULES_STATES)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return {};
    const parsed = safeJsonParse<unknown>(row.value_json, {});
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Partial<Record<string, boolean>>)
      : {};
  } catch {
    return {};
  }
}

export async function getPluginPurgePreview(rawDb: D1Database, id: string) {
  const configsMap = await readPluginConfigsMap(rawDb);
  return inspectPluginData(rawDb, id, Boolean(configsMap[id]));
}

export async function purgePluginDataById(
  host: ServerPluginHost,
  env: RinEnv,
  rawDb: D1Database,
  userDb: D1Database,
  id: string,
): Promise<PluginPurgeResultDTO> {
  const manifests = host.getAllManifests();
  const lockedIds = parseLockedModuleIds(env.RIN_FORCE_PLUGINS, manifests);
  if (lockedIds.has(id)) {
    throw AppError.raw("BAD_REQUEST", 400, "Locked plugins cannot be purged");
  }

  const overrides = await readModuleOverrides(rawDb);
  const states = resolveModuleStates(overrides, manifests, lockedIds);
  if (host.entries.has(id) && states[id]) {
    throw AppError.raw("BAD_REQUEST", 400, "Disable the plugin before purging its data");
  }

  const entry = host.entries.get(id);
  if (entry) {
    try {
      const def = await entry.load();
      if (def.onUninstall) {
        await def.onUninstall({
          db: rawDb as never,
          kv: createPluginKvStore(rawDb, id),
        });
      }
    } catch (err) {
      console.warn(`[plugin:${id}] onUninstall hook failed:`, err);
    }
  }

  const purged = await purgePluginStorage(rawDb, id);
  invalidateTableOwnershipCache(env.DB, id);
  invalidateTableOwnershipCache(rawDb, id);
  const configsMap = await readPluginConfigsMap(rawDb);
  const hadConfig = Boolean(configsMap[id]);
  if (hadConfig) {
    delete configsMap[id];
  }
  const nextOverrides = { ...overrides };
  if (host.entries.has(id)) {
    nextOverrides[id] = false;
  } else {
    delete nextOverrides[id];
  }

  const cacheEpoch = await upsertSiteSettingsWithEpochBump(rawDb, [
    { key: SETTING_KEYS.PLUGIN_CONFIGS, value: configsMap, isPublic: false },
    { key: SETTING_KEYS.MODULES_STATES, value: nextOverrides, isPublic: true },
  ]);

  invalidateServerPluginSnapshot(env.DB);
  await host.reconcile(env, userDb);

  return {
    ok: true,
    pluginId: id,
    droppedTables: purged.droppedTables,
    deletedKvRows: purged.deletedKvRows,
    clearedConfig: hadConfig,
    clearedMigrations: purged.clearedMigrations,
    cacheEpoch,
  };
}

export async function collectOrphanPluginData(params: {
  rawDb: D1Database;
  knownIds: ReadonlySet<string>;
  configsMap: Record<string, Record<string, unknown>>;
  registeredTableRows?: Array<{ plugin_id: string; table_name: string }>;
  sqliteTables?: string[];
  pluginKvPluginIds?: string[];
  pluginKvCounts?: ReadonlyMap<string, number>;
  appliedMigrationNames: string[];
}): Promise<PluginOrphanDataDTO[]> {
  const {
    rawDb,
    knownIds,
    configsMap,
    registeredTableRows,
    sqliteTables,
    pluginKvPluginIds,
    pluginKvCounts,
    appliedMigrationNames,
  } = params;
  const orphanIds = await listOrphanedPluginIds(
    rawDb,
    knownIds,
    Object.keys(configsMap),
    registeredTableRows && pluginKvPluginIds
      ? {
          pluginTablePluginIds: [...new Set(registeredTableRows.map((r) => r.plugin_id))],
          pluginKvPluginIds,
          appliedMigrationNames,
        }
      : undefined,
  );
  if (orphanIds.length === 0) return [];

  const orphanTablesById =
    registeredTableRows && sqliteTables
      ? await listAllOwnedPluginTables(rawDb, orphanIds, {
          registeredRows: registeredTableRows,
          sqliteTables,
        })
      : null;

  if (orphanTablesById && pluginKvCounts) {
    const migrationCounts = new Map<string, number>();
    for (const name of appliedMigrationNames) {
      if (!name.startsWith("plugin:")) continue;
      const pid = name.split(":")[1];
      if (!pid) continue;
      migrationCounts.set(pid, (migrationCounts.get(pid) ?? 0) + 1);
    }
    return orphanIds.map((id) => ({
      pluginId: id,
      tables: orphanTablesById.get(id) ?? [],
      kvCount: pluginKvCounts.get(id) ?? 0,
      hasConfig: Boolean(configsMap[id]),
      migrationCount: migrationCounts.get(id) ?? 0,
    }));
  }

  return Promise.all(
    orphanIds.map(async (id) => {
      const inspected = await inspectPluginData(
        rawDb,
        id,
        Boolean(configsMap[id]),
        orphanTablesById?.get(id),
      );
      return {
        pluginId: id,
        tables: inspected.tables.map((t) => t.name),
        kvCount: inspected.kvCount,
        hasConfig: inspected.hasConfig,
        migrationCount: inspected.migrationNames.length,
      };
    }),
  );
}
