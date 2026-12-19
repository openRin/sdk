import { describe, expect, test } from "bun:test";
import { ServerTiming, summarizeSql, wrapD1WithTiming } from "../infra/timing.ts";

describe("timing helpers", () => {
  test("summarizeSql extracts verb/table and caches within bounded map", () => {
    expect(summarizeSql("SELECT * FROM entries WHERE id = ?")).toBe("SELECT entries");
    expect(summarizeSql("  insert into tags (name) values (?)")).toBe("INSERT tags");
    expect(summarizeSql("UPDATE site_settings SET value = ?")).toBe("UPDATE site_settings");
    expect(summarizeSql("PRAGMA foreign_keys = ON")).toBe("PRAGMA");

    for (let i = 0; i < 300; i++) {
      expect(summarizeSql(`SELECT * FROM tbl_${i} WHERE id = 1`)).toBe(`SELECT tbl_${i}`);
    }
  });

  test("wrapD1WithTiming skips summarizeSql on batch statements and records lazy labels on direct calls", async () => {
    const timing = new ServerTiming();
    const rawStmt = {
      bind() {
        return rawStmt;
      },
      async first() {
        return { id: 1, meta: { duration: 1.2, served_by_primary: true } };
      },
      async all() {
        return { results: [], success: true, meta: { duration: 0.8 } };
      },
      async raw() {
        return [];
      },
      async run() {
        return { results: [], success: true, meta: {} };
      },
    } as unknown as D1PreparedStatement;

    const rawDb = {
      prepare() {
        return rawStmt;
      },
      async batch(stmts: D1PreparedStatement[]) {
        expect(stmts).toHaveLength(2);
        return stmts.map(() => ({ results: [], success: true, meta: { duration: 0.5 } }));
      },
      async exec() {
        return { count: 1, duration: 0.1 };
      },
      withSession() {
        return rawDb;
      },
      async dump() {
        return new ArrayBuffer(0);
      },
    } as unknown as D1Database;

    const wrapped = wrapD1WithTiming(rawDb, timing);
    const s1 = wrapped.prepare("SELECT * FROM alpha_table");
    const s2 = wrapped.prepare("SELECT * FROM beta_table");
    await wrapped.batch([s1, s2]);
    await wrapped.prepare("SELECT * FROM gamma_table").first();

    const header = timing.formatHeader(false);
    expect(header).toContain("d1_1;");
    expect(header).toContain("BATCH 2");
    expect(header).toContain("d1_2;");
    expect(header).toContain("SELECT gamma_table");
    expect(header).not.toContain("alpha_table");
    expect(header).not.toContain("beta_table");
  });
});
