export type RecordStatementFn = (
  sql: string,
  params: readonly unknown[],
  rows: readonly unknown[] | null,
) => void;

interface StmtMeta {
  raw: D1PreparedStatement;
  sql: string;
  params: unknown[];
}

const ACTIVE_READ_TRACE_DEPS = new WeakMap<object, Set<string>>();
const STMT_META = new WeakMap<object, StmtMeta>();

export function getActiveReadTraceDeps(db: unknown): Set<string> | undefined {
  if (!db || typeof db !== "object") return undefined;
  return ACTIVE_READ_TRACE_DEPS.get(db);
}

function wrapStmt<T extends D1PreparedStatement>(
  stmt: T,
  sql: string,
  params: unknown[],
  record: RecordStatementFn,
): T {
  const meta: StmtMeta = { raw: stmt, sql, params };
  const proxy = new Proxy(stmt, {
    get(target, prop, receiver) {
      if (prop === "bind") {
        return (...values: unknown[]) => wrapStmt(target.bind(...values) as T, sql, values, record);
      }
      if (prop === "all") {
        return async <R = unknown>() => {
          const res = await target.all<R>();
          record(sql, params, res?.results ?? null);
          return res;
        };
      }
      if (prop === "first") {
        return async <R = unknown>(colName?: string) => {
          const res = await (colName ? target.first<R>(colName) : target.first<R>());
          record(sql, params, res != null && typeof res === "object" ? [res] : null);
          return res;
        };
      }
      if (prop === "run") {
        return async <R = unknown>() => {
          const res = await target.run<R>();
          record(sql, params, res?.results ?? null);
          return res;
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  STMT_META.set(proxy as unknown as object, meta);
  return proxy;
}

export function wrapD1WithRecorder(
  db: D1Database | D1DatabaseSession,
  record: RecordStatementFn,
  readDeps?: Set<string>,
): D1Database {
  const wrapped = {
    prepare(query: string) {
      return wrapStmt(db.prepare(query), query, [], record);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const metas = statements.map((s) => STMT_META.get(s as unknown as object));
      const rawStmts = statements.map((s, i) => metas[i]?.raw ?? s);
      const results = await db.batch<T>(rawStmts);
      for (let i = 0; i < metas.length; i += 1) {
        const meta = metas[i];
        if (!meta) continue;
        record(meta.sql, meta.params, results[i]?.results ?? null);
      }
      return results;
    },
    exec(query: string) {
      return (db as D1Database).exec(query);
    },
    withSession(constraintOrBookmark?: string) {
      const session =
        typeof (db as D1Database).withSession === "function"
          ? (db as D1Database).withSession(constraintOrBookmark)
          : db;
      return wrapD1WithRecorder(
        session as unknown as D1Database,
        record,
        readDeps,
      ) as unknown as D1DatabaseSession;
    },
    dump() {
      return (db as D1Database).dump();
    },
  } as unknown as D1Database;
  if (readDeps) {
    ACTIVE_READ_TRACE_DEPS.set(wrapped, readDeps);
  }
  return wrapped;
}
