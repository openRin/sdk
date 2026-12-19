/// <reference types="bun" />
import type { Database, SQLQueryBindings } from "bun:sqlite";

export type QueryKind = "first" | "all" | "run" | "batch";

export interface QueryEvent {
  kind: QueryKind;
  sql: string;
  params: unknown[];
  rows: number;
  changes: number;
  wireBytes: number;
  plan: string;
}

export interface DbMetrics {
  rtts: number;
  batches: number;
  queries: number;
  rowsReturned: number;
  changes: number;
  wireBytes: number;
  events: QueryEvent[];
  returnedColumns: string[];
}

export interface InstrumentedD1 {
  sqlite: Database;
  db: D1Database;
  resetMetrics(): void;
  snapshot(): DbMetrics;
  explain(sql: string, params?: readonly unknown[]): string;
}

const encoder = new TextEncoder();

function measureWireBytes(value: unknown): number {
  if (value === null || value === undefined) return 0;
  return encoder.encode(JSON.stringify(value)).byteLength;
}

function collectColumns(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === "object") {
        for (const key of Object.keys(item)) out.add(key);
      }
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) out.add(key);
  }
}

export function explainPlan(
  sqlite: Database,
  sql: string,
  params: readonly unknown[] = [],
): string {
  const rows = sqlite
    .query(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...(params as SQLQueryBindings[])) as Array<{ detail: string }>;
  return rows.map((r) => r.detail).join(" | ");
}

function safeExplain(sqlite: Database, sql: string, params: readonly unknown[]): string {
  try {
    return explainPlan(sqlite, sql, params);
  } catch {
    return "";
  }
}

export function createInstrumentedD1(sqlite: Database): InstrumentedD1 {
  let inBatch = false;
  let metrics: DbMetrics = {
    rtts: 0,
    batches: 0,
    queries: 0,
    rowsReturned: 0,
    changes: 0,
    wireBytes: 0,
    events: [],
    returnedColumns: [],
  };
  let columnSet = new Set<string>();

  const resetMetrics = () => {
    columnSet = new Set<string>();
    metrics = {
      rtts: 0,
      batches: 0,
      queries: 0,
      rowsReturned: 0,
      changes: 0,
      wireBytes: 0,
      events: [],
      returnedColumns: [],
    };
  };

  const recordColumns = (value: unknown) => {
    collectColumns(value, columnSet);
    metrics.returnedColumns = [...columnSet];
  };

  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() => {
        const plan = safeExplain(sqlite, query, bound);
        const row =
          (sqlite.query(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null;
        const wireBytes = row ? measureWireBytes(row) : 0;
        const rows = row ? 1 : 0;
        metrics.queries += 1;
        if (!inBatch) metrics.rtts += 1;
        metrics.rowsReturned += rows;
        metrics.wireBytes += wireBytes;
        recordColumns(row);
        metrics.events.push({
          kind: "first",
          sql: query,
          params: bound,
          rows,
          changes: 0,
          wireBytes,
          plan,
        });
        return row;
      },
      all: async <T = unknown>() => {
        const plan = safeExplain(sqlite, query, bound);
        const results = sqlite.query(query).all(...(bound as SQLQueryBindings[])) as T[];
        const wireBytes = measureWireBytes(results);
        metrics.queries += 1;
        if (!inBatch) metrics.rtts += 1;
        metrics.rowsReturned += results.length;
        metrics.wireBytes += wireBytes;
        recordColumns(results);
        metrics.events.push({
          kind: "all",
          sql: query,
          params: bound,
          rows: results.length,
          changes: 0,
          wireBytes,
          plan,
        });
        return { success: true, results, meta: {} } as D1Result<T>;
      },
      run: async () => {
        const plan = safeExplain(sqlite, query, bound);
        const info = sqlite.query(query).run(...(bound as SQLQueryBindings[]));
        const changes = Number(info.changes ?? 0);
        metrics.queries += 1;
        if (!inBatch) metrics.rtts += 1;
        metrics.changes += changes;
        metrics.events.push({
          kind: "run",
          sql: query,
          params: bound,
          rows: 0,
          changes,
          wireBytes: 0,
          plan,
        });
        return { success: true, results: [], meta: { changes } } as unknown as D1Result;
      },
      raw: async () => [],
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare: (q: string) => wrapStmt(q),
    dump: async () => new ArrayBuffer(0),
    exec: async (q: string) => {
      sqlite.exec(q);
      return { count: 0, duration: 0 };
    },
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      if (stmts.length === 0) return [];
      const startIdx = metrics.events.length;
      const prevInBatch = inBatch;
      inBatch = true;
      const results: D1Result<T>[] = [];
      try {
        for (const stmt of stmts) {
          results.push(await stmt.all<T>());
        }
      } finally {
        inBatch = prevInBatch;
      }
      const inner = metrics.events.splice(startIdx);
      metrics.rtts += 1;
      metrics.batches += 1;
      metrics.events.push({
        kind: "batch",
        sql: inner.map((e) => e.sql).join(" || "),
        params: [],
        rows: inner.reduce((sum, e) => sum + e.rows, 0),
        changes: inner.reduce((sum, e) => sum + e.changes, 0),
        wireBytes: inner.reduce((sum, e) => sum + e.wireBytes, 0),
        plan: inner.map((e) => e.plan).join(" || "),
      });
      return results;
    },
    withSession: () => db,
  } as unknown as D1Database;

  return {
    sqlite,
    db,
    resetMetrics,
    snapshot: () => ({ ...metrics, events: [...metrics.events], returnedColumns: [...columnSet] }),
    explain: (sql: string, params: readonly unknown[] = []) => explainPlan(sqlite, sql, params),
  };
}
