import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { splitSqlStatements } from "@openrin/db/migrations";

export type SqliteD1Database = D1Database & {
  readonly sqlite: Database;
  close(): void;
};

interface InternalPreparedStatement extends D1PreparedStatement {
  readonly [EXEC_SYNC]: () => D1Result<Record<string, unknown>>;
}

const EXEC_SYNC = Symbol("sqlite-d1-exec-sync");

function normalizeBinding(value: unknown): SQLQueryBindings {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return value;
  }
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return String(value);
}

function isReadOnlySql(query: string): boolean {
  const stripped = query.replace(/^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)*/g, "").trimStart();
  if (/^(?:SELECT|PRAGMA|EXPLAIN|VALUES)\b/i.test(stripped)) return true;
  if (/^WITH\b/i.test(stripped)) {
    return !/\b(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(stripped);
  }
  return false;
}

function isStatementReadOnly(stmt: Statement, query: string): boolean {
  const nativeReadOnly = (stmt as Statement & { readonly?: unknown }).readonly;
  if (typeof nativeReadOnly === "boolean") return nativeReadOnly;
  return isReadOnlySql(query);
}

function buildD1Meta(
  duration: number,
  changes: number,
  lastRowId: number,
  rowsRead: number,
  rowsWritten: number,
): D1Meta & Record<string, unknown> {
  return {
    duration,
    size_after: 0,
    rows_read: rowsRead,
    rows_written: rowsWritten,
    last_row_id: lastRowId,
    changed_db: changes > 0 || rowsWritten > 0,
    changes,
  };
}

export function createSqliteD1Database(dbPath: string): SqliteD1Database {
  const isMemory = dbPath === ":memory:";
  if (!isMemory) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const sqlite = new Database(dbPath, { create: true });
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA synchronous = NORMAL;");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");

  const writeMetaStmt = sqlite.prepare("SELECT changes() AS changes, last_insert_rowid() AS id");
  let closed = false;
  let bookmarkSeq = 1;
  const bumpBookmark = () => {
    bookmarkSeq += 1;
  };
  const currentBookmark = () => `bun-sqlite-${bookmarkSeq}`;

  function executeSync(
    query: string,
    params: readonly SQLQueryBindings[],
  ): D1Result<Record<string, unknown>> {
    const start = performance.now();
    const compiled = sqlite.prepare(query);
    try {
      const hasResultColumns = compiled.columnNames.length > 0;
      const readOnly = isStatementReadOnly(compiled, query);

      if (hasResultColumns) {
        const results = compiled.all(...params) as Record<string, unknown>[];
        const duration = performance.now() - start;
        let changes = 0;
        let lastRowId = 0;
        if (!readOnly) {
          const info = writeMetaStmt.get() as { changes: number; id: number } | null;
          changes = Number(info?.changes ?? results.length);
          lastRowId = Number(info?.id ?? 0);
          bumpBookmark();
        }
        return {
          success: true,
          results,
          meta: buildD1Meta(duration, changes, lastRowId, results.length, readOnly ? 0 : changes),
        };
      }

      const info = compiled.run(...params);
      const duration = performance.now() - start;
      const changes = Number(info.changes ?? 0);
      const lastRowId = Number(info.lastInsertRowid ?? 0);
      if (!readOnly || changes > 0) {
        bumpBookmark();
      }
      return {
        success: true,
        results: [],
        meta: buildD1Meta(duration, changes, lastRowId, 0, changes),
      };
    } finally {
      compiled.finalize();
    }
  }

  function executeFirstSync(
    query: string,
    params: readonly SQLQueryBindings[],
  ): Record<string, unknown> | null {
    const compiled = sqlite.prepare(query);
    try {
      const hasResultColumns = compiled.columnNames.length > 0;
      const readOnly = isStatementReadOnly(compiled, query);

      if (!hasResultColumns) {
        const info = compiled.run(...params);
        if (!readOnly || Number(info.changes ?? 0) > 0) bumpBookmark();
        return null;
      }

      if (readOnly) {
        return (compiled.get(...params) as Record<string, unknown> | null) ?? null;
      }

      const results = compiled.all(...params) as Record<string, unknown>[];
      bumpBookmark();
      return results[0] ?? null;
    } finally {
      compiled.finalize();
    }
  }

  function createStatement(
    query: string,
    boundValues: readonly SQLQueryBindings[] = [],
  ): InternalPreparedStatement {
    const stmt: InternalPreparedStatement = {
      [EXEC_SYNC]: () => executeSync(query, boundValues),
      bind(...values: unknown[]): D1PreparedStatement {
        return createStatement(query, values.map(normalizeBinding));
      },
      async first<T = unknown>(colName?: string): Promise<T | null> {
        const row = executeFirstSync(query, boundValues);
        if (!row) return null;
        if (colName !== undefined) {
          if (!(colName in row)) {
            throw new Error(`D1_ERROR: no such column: ${colName}`);
          }
          return (row[colName] as T) ?? null;
        }
        return row as T;
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return executeSync(query, boundValues) as D1Result<T>;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return executeSync(query, boundValues) as D1Result<T>;
      },
      async raw<T = unknown[]>(options?: {
        columnNames?: boolean;
      }): Promise<T[] | [string[], ...T[]]> {
        const compiled = sqlite.prepare(query);
        try {
          const readOnly = isStatementReadOnly(compiled, query);
          const cols = options?.columnNames ? [...compiled.columnNames] : null;
          const rows = compiled.values(...boundValues) as T[];
          if (!readOnly) {
            bumpBookmark();
          }
          if (cols) {
            return [cols, ...rows] as [string[], ...T[]];
          }
          return rows;
        } finally {
          compiled.finalize();
        }
      },
    } as InternalPreparedStatement;
    return stmt;
  }

  const runBatchTransaction = sqlite.transaction(
    (statements: readonly D1PreparedStatement[]): D1Result<Record<string, unknown>>[] => {
      const results: D1Result<Record<string, unknown>>[] = [];
      for (const stmt of statements) {
        const execFn = (stmt as InternalPreparedStatement)[EXEC_SYNC];
        if (typeof execFn !== "function") {
          throw new Error("D1_ERROR: batch() only accepts statements created by this database");
        }
        results.push(execFn());
      }
      return results;
    },
  );

  async function batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    if (statements.length === 0) return [];
    const prevBookmark = bookmarkSeq;
    try {
      return runBatchTransaction(statements) as D1Result<T>[];
    } catch (err) {
      bookmarkSeq = prevBookmark;
      throw err;
    }
  }

  async function exec(query: string): Promise<D1ExecResult> {
    const start = performance.now();
    const stmts = splitSqlStatements(query);
    sqlite.exec(query);
    bumpBookmark();
    return {
      count: stmts.length,
      duration: performance.now() - start,
    };
  }

  async function dump(): Promise<ArrayBuffer> {
    const bytes = sqlite.serialize();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }

  function withSession(_constraintOrBookmark?: string): D1DatabaseSession {
    return {
      prepare: (query: string) => createStatement(query),
      batch,
      getBookmark: () => currentBookmark(),
    };
  }

  return {
    sqlite,
    prepare: (query: string) => createStatement(query),
    batch,
    exec,
    dump,
    withSession,
    close() {
      if (closed) return;
      closed = true;
      try {
        writeMetaStmt.finalize();
      } catch {
        // Ignore already-finalized statement
      }
      if (!isMemory) {
        try {
          sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        } catch {
          // Best-effort WAL checkpoint before closing
        }
      }
      sqlite.close(false);
    },
  };
}
