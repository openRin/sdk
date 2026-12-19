import { describe, expect, test } from "bun:test";
import { shouldTouchPat } from "../../handlers/mcp-fast.ts";

describe("mcp-fast PAT last_used throttle cache", () => {
  test("throttles touches within 60s and allows again after TTL expires", () => {
    const d1 = {} as D1Database;
    const base = 1_000_000;

    expect(shouldTouchPat(d1, 1, base)).toBe(true);
    expect(shouldTouchPat(d1, 1, base + 59_999)).toBe(false);
    expect(shouldTouchPat(d1, 1, base + 60_000)).toBe(true);
    expect(shouldTouchPat(d1, 1, base + 60_001)).toBe(false);
  });

  test("evicts expired entries before active ones when hitting the 256 entry bound", () => {
    const d1 = {} as D1Database;
    const base = 2_000_000;

    // Insert 10 entries that will expire by base + 65_000
    for (let id = 1; id <= 10; id++) {
      expect(shouldTouchPat(d1, id, base)).toBe(true);
    }
    // Insert 246 active entries at base + 10_000 (total = 256)
    for (let id = 11; id <= 256; id++) {
      expect(shouldTouchPat(d1, id, base + 10_000)).toBe(true);
    }

    // At base + 65_000, ids 1..10 are expired while ids 11..256 are still within 60s TTL.
    // Adding id 257 must evict expired ids without dropping active id 11.
    expect(shouldTouchPat(d1, 257, base + 65_000)).toBe(true);
    expect(shouldTouchPat(d1, 11, base + 65_000)).toBe(false);
    expect(shouldTouchPat(d1, 1, base + 65_000)).toBe(true);
  });

  test("evicts oldest active entries when all 256 entries are still within TTL", () => {
    const d1 = {} as D1Database;
    const base = 3_000_000;

    for (let id = 1; id <= 256; id++) {
      expect(shouldTouchPat(d1, id, base)).toBe(true);
    }
    // Insert 257 while all 256 are fresh -> id 1 must be evicted as oldest
    expect(shouldTouchPat(d1, 257, base + 1_000)).toBe(true);
    // id 2 is still cached, id 1 was evicted so it touches again
    expect(shouldTouchPat(d1, 2, base + 1_000)).toBe(false);
    expect(shouldTouchPat(d1, 1, base + 1_000)).toBe(true);
  });
});
