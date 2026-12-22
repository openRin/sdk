import {
  CORE_HOST_TABLES,
  escapeLikePrefix,
  listOwnedPluginTables,
  SAFE_TABLE_IDENT_RE,
} from "./plugin-storage.ts";

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such (?:table|column)/i.test(msg);
}

export async function inspectPluginData(
  db: D1Database,
  pluginId: string,
  hasConfig: boolean,
  preloadedTableNames?: readonly string[],
): Promise<{
  pluginId: string;
  tables: Array<{ name: string; rowCount: number }>;
  kvCount: number;
  hasConfig: boolean;
  migrationNames: string[];
}> {
  const rawTableNames = preloadedTableNames ?? (await listOwnedPluginTables(db, pluginId));
  const tableNames = rawTableNames.filter(
    (name) => SAFE_TABLE_IDENT_RE.test(name) && !CORE_HOST_TABLES.has(name),
  );
  const tables: Array<{ name: string; rowCount: number }> = [];
  let kvCount = 0;
  let migrationNames: string[] = [];

  try {
    const stmts: D1PreparedStatement[] = [
      db.prepare("SELECT COUNT(*) AS cnt FROM plugin_kv WHERE plugin_id = ?").bind(pluginId),
      db
        .prepare("SELECT name FROM d1_migrations WHERE name LIKE ? ESCAPE '\\' ORDER BY id ASC")
        .bind(`plugin:${escapeLikePrefix(pluginId)}:%`),
      ...tableNames.map((name) => db.prepare(`SELECT COUNT(*) AS cnt FROM "${name}"`)),
    ];
    const results = await db.batch(stmts);
    const kvRow = (results[0]?.results?.[0] ?? null) as { cnt?: number } | null;
    kvCount = Number(kvRow?.cnt ?? 0);
    migrationNames = ((results[1]?.results ?? []) as Array<{ name: string }>).map((r) => r.name);
    for (let i = 0; i < tableNames.length; i++) {
      const row = (results[i + 2]?.results?.[0] ?? null) as { cnt?: number } | null;
      tables.push({ name: tableNames[i]!, rowCount: Number(row?.cnt ?? 0) });
    }
    return { pluginId, tables, kvCount, hasConfig, migrationNames };
  } catch (err) {
    if (!isMissingTableError(err)) {
      throw err;
    }
  }

  for (const name of tableNames) {
    try {
      const row = await db
        .prepare(`SELECT COUNT(*) AS cnt FROM "${name}"`)
        .first<{ cnt?: number }>();
      tables.push({ name, rowCount: Number(row?.cnt ?? 0) });
    } catch (err) {
      if (!isMissingTableError(err)) {
        throw err;
      }
    }
  }

  try {
    const kvRow = await db
      .prepare("SELECT COUNT(*) AS cnt FROM plugin_kv WHERE plugin_id = ?")
      .bind(pluginId)
      .first<{ cnt?: number }>();
    kvCount = Number(kvRow?.cnt ?? 0);
  } catch (err) {
    if (!isMissingTableError(err)) {
      throw err;
    }
    kvCount = 0;
  }

  try {
    const migRes = await db
      .prepare("SELECT name FROM d1_migrations WHERE name LIKE ? ESCAPE '\\' ORDER BY id ASC")
      .bind(`plugin:${escapeLikePrefix(pluginId)}:%`)
      .all<{ name: string }>();
    migrationNames = (migRes.results ?? []).map((r) => r.name);
  } catch (err) {
    if (!isMissingTableError(err)) {
      throw err;
    }
    migrationNames = [];
  }

  return {
    pluginId,
    tables,
    kvCount,
    hasConfig,
    migrationNames,
  };
}

export interface PreloadedOrphanScanData {
  readonly pluginTablePluginIds?: readonly string[];
  readonly pluginKvPluginIds?: readonly string[];
  readonly appliedMigrationNames?: readonly string[];
}

export async function listOrphanedPluginIds(
  db: D1Database,
  knownPluginIds: ReadonlySet<string>,
  configPluginIds: readonly string[],
  preloaded?: PreloadedOrphanScanData,
): Promise<string[]> {
  const candidates = new Set<string>();
  for (const id of configPluginIds) {
    if (!knownPluginIds.has(id)) candidates.add(id);
  }
  if (preloaded?.pluginTablePluginIds) {
    for (const pid of preloaded.pluginTablePluginIds) {
      if (!knownPluginIds.has(pid)) candidates.add(pid);
    }
  } else {
    try {
      const tblRes = await db
        .prepare("SELECT DISTINCT plugin_id FROM plugin_tables")
        .all<{ plugin_id: string }>();
      for (const r of tblRes.results ?? []) {
        if (!knownPluginIds.has(r.plugin_id)) candidates.add(r.plugin_id);
      }
    } catch (err) {
      if (!isMissingTableError(err)) {
        throw err;
      }
    }
  }

  if (preloaded?.pluginKvPluginIds) {
    for (const pid of preloaded.pluginKvPluginIds) {
      if (!knownPluginIds.has(pid)) candidates.add(pid);
    }
  } else {
    try {
      const kvRes = await db
        .prepare("SELECT plugin_id, COUNT(*) AS cnt FROM plugin_kv GROUP BY plugin_id")
        .all<{ plugin_id: string; cnt: number }>();
      for (const r of kvRes.results ?? []) {
        if (!knownPluginIds.has(r.plugin_id)) candidates.add(r.plugin_id);
      }
    } catch (err) {
      if (!isMissingTableError(err)) {
        throw err;
      }
    }
  }

  if (preloaded?.appliedMigrationNames) {
    for (const name of preloaded.appliedMigrationNames) {
      if (!name.startsWith("plugin:")) continue;
      const pid = name.split(":")[1];
      if (pid && !knownPluginIds.has(pid)) candidates.add(pid);
    }
  } else {
    try {
      const migRes = await db
        .prepare("SELECT name FROM d1_migrations WHERE name LIKE 'plugin:%'")
        .all<{ name: string }>();
      for (const r of migRes.results ?? []) {
        const parts = r.name.split(":");
        const pid = parts[1];
        if (pid && !knownPluginIds.has(pid)) candidates.add(pid);
      }
    } catch (err) {
      if (!isMissingTableError(err)) {
        throw err;
      }
    }
  }
  return [...candidates].sort();
}

export async function purgePluginStorage(
  db: D1Database,
  pluginId: string,
): Promise<{
  droppedTables: string[];
  failedTables: string[];
  deletedKvRows: number;
  clearedMigrations: number;
}> {
  const tableNames = await listOwnedPluginTables(db, pluginId);
  const droppedTables: string[] = [];

  let remaining = tableNames.filter(
    (name) => !CORE_HOST_TABLES.has(name) && SAFE_TABLE_IDENT_RE.test(name),
  );
  // Multi-pass drop to handle child->parent FK ordering without relying on caller order
  while (remaining.length > 0) {
    const failed: string[] = [];
    for (const name of remaining) {
      try {
        await db.prepare(`DROP TABLE IF EXISTS "${name}"`).run();
        droppedTables.push(name);
      } catch (err) {
        console.warn(`[db] Failed to drop plugin table "${name}" for "${pluginId}":`, err);
        failed.push(name);
      }
    }
    if (failed.length === remaining.length) {
      remaining = failed;
      break;
    }
    remaining = failed;
  }

  const failedTables = remaining;
  if (failedTables.length > 0) {
    console.warn(
      `[db] purgePluginStorage left ${failedTables.length} table(s) undropped for "${pluginId}": ${failedTables.join(", ")}`,
    );
  }

  let deletedKvRows = 0;
  let clearedMigrations = 0;
  const shouldClearMigrations = failedTables.length === 0;
  const clearDroppedTablesStmts = (): D1PreparedStatement[] => {
    if (shouldClearMigrations) {
      return [db.prepare("DELETE FROM plugin_tables WHERE plugin_id = ?").bind(pluginId)];
    }
    return droppedTables.map((name) =>
      db
        .prepare("DELETE FROM plugin_tables WHERE plugin_id = ? AND table_name = ?")
        .bind(pluginId, name),
    );
  };

  try {
    const stmts: D1PreparedStatement[] = [];
    let migIdx = -1;
    if (shouldClearMigrations) {
      migIdx = stmts.length;
      stmts.push(
        db
          .prepare("DELETE FROM d1_migrations WHERE name LIKE ? ESCAPE '\\' RETURNING 1")
          .bind(`plugin:${escapeLikePrefix(pluginId)}:%`),
      );
    }
    stmts.push(...clearDroppedTablesStmts());
    const kvIdx = stmts.length;
    stmts.push(db.prepare("DELETE FROM plugin_kv WHERE plugin_id = ? RETURNING 1").bind(pluginId));

    const results = await db.batch(stmts);
    deletedKvRows = results[kvIdx]?.results?.length ?? 0;
    clearedMigrations = migIdx >= 0 ? (results[migIdx]?.results?.length ?? 0) : 0;
  } catch (err) {
    if (!isMissingTableError(err)) {
      throw err;
    }
    try {
      const delKv = await db
        .prepare("DELETE FROM plugin_kv WHERE plugin_id = ? RETURNING 1")
        .bind(pluginId)
        .all();
      deletedKvRows = delKv.results?.length ?? 0;
    } catch (kvErr) {
      if (!isMissingTableError(kvErr)) {
        throw kvErr;
      }
    }

    for (const stmt of clearDroppedTablesStmts()) {
      try {
        await stmt.run();
      } catch (tblErr) {
        if (!isMissingTableError(tblErr)) {
          throw tblErr;
        }
      }
    }

    if (shouldClearMigrations) {
      try {
        const delMig = await db
          .prepare("DELETE FROM d1_migrations WHERE name LIKE ? ESCAPE '\\' RETURNING 1")
          .bind(`plugin:${escapeLikePrefix(pluginId)}:%`)
          .all();
        clearedMigrations = delMig.results?.length ?? 0;
      } catch (migErr) {
        if (!isMissingTableError(migErr)) {
          throw migErr;
        }
      }
    }
  }

  return {
    droppedTables,
    failedTables,
    deletedKvRows,
    clearedMigrations,
  };
}
