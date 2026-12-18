import { describe, expect, it } from "bun:test";
import {
  batchInChunks,
  D1_MAX_BIND_PARAMS,
  D1_SAFE_IN_CHUNK_SIZE,
  prepSql,
  sql,
} from "../index.ts";

function createFakeD1() {
  const preparedCalls: Array<{ text: string; params: unknown[] }> = [];
  const batchSizes: number[] = [];

  const db = {
    prepare(text: string) {
      return {
        bind(...params: unknown[]) {
          const stmt = { __stmt: true, text, params };
          preparedCalls.push({ text, params });
          return stmt as unknown as D1PreparedStatement;
        },
      } as unknown as D1PreparedStatement;
    },
    async batch(stmts: D1PreparedStatement[]) {
      batchSizes.push(stmts.length);
      return stmts.map((raw) => {
        const stmt = raw as unknown as { text: string; params: unknown[] };
        return {
          success: true,
          results: stmt.params.map((id) => ({ id })),
          meta: {},
        };
      }) as unknown as D1Result[];
    },
  } as unknown as D1Database;

  return { db, preparedCalls, batchSizes };
}

describe("batchInChunks", () => {
  it("exports D1 bind parameter constants", () => {
    expect(D1_MAX_BIND_PARAMS).toBe(100);
    expect(D1_SAFE_IN_CHUNK_SIZE).toBe(80);
  });

  it("returns empty array without invoking D1 for empty input", async () => {
    const { db, preparedCalls, batchSizes } = createFakeD1();
    const rows = await batchInChunks(
      db,
      [],
      (chunk) => sql`SELECT * FROM t WHERE id IN ${sql.in(chunk)}`,
    );
    expect(rows).toEqual([]);
    expect(preparedCalls).toHaveLength(0);
    expect(batchSizes).toHaveLength(0);
  });

  it("splits >80 items into safe D1_SAFE_IN_CHUNK_SIZE chunks using SqlQuery", async () => {
    const { db, preparedCalls, batchSizes } = createFakeD1();
    const ids = Array.from({ length: 185 }, (_, i) => i + 1);
    const rows = await batchInChunks<number, { id: number }>(
      db,
      ids,
      (chunk) => sql`SELECT id FROM entries WHERE id IN ${sql.in(chunk)}`,
    );

    expect(preparedCalls).toHaveLength(3);
    expect(preparedCalls.map((c) => c.params.length)).toEqual([80, 80, 25]);
    expect(batchSizes).toEqual([3]);
    expect(rows).toHaveLength(185);
    expect(rows[0]).toEqual({ id: 1 });
    expect(rows[184]).toEqual({ id: 185 });
  });

  it("clamps chunkSize to D1_MAX_BIND_PARAMS and respects batchSize with D1PreparedStatement", async () => {
    const { db, preparedCalls, batchSizes } = createFakeD1();
    const ids = Array.from({ length: 250 }, (_, i) => i + 1);
    const rows = await batchInChunks<number, { id: number }>(
      db,
      ids,
      (chunk) => prepSql(db, sql`SELECT id FROM items WHERE id IN ${sql.in(chunk)}`),
      { chunkSize: 999, batchSize: 2 },
    );

    expect(preparedCalls.map((c) => c.params.length)).toEqual([100, 100, 50]);
    expect(batchSizes).toEqual([2, 1]);
    expect(rows).toHaveLength(250);
  });
});
