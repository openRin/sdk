/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { buildPaginationSlots, clampPage, parseJumpPage } from "../lib/pagination.ts";

function formatSlots(current: number, total: number): Array<number | "..."> {
  return buildPaginationSlots(current, total).map((slot) =>
    slot.type === "ellipsis" ? "..." : slot.page,
  );
}

describe("pagination helpers", () => {
  test("renders single page and <=7 pages without ellipsis", () => {
    expect(formatSlots(1, 1)).toEqual([1]);
    expect(formatSlots(1, 0)).toEqual([1]);
    expect(formatSlots(1, 2)).toEqual([1, 2]);
    expect(formatSlots(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test("keeps a compact window near the start for >7 pages", () => {
    expect(formatSlots(1, 8)).toEqual([1, 2, 3, 4, 5, "...", 8]);
    expect(formatSlots(1, 20)).toEqual([1, 2, 3, 4, 5, "...", 20]);
    expect(formatSlots(4, 20)).toEqual([1, 2, 3, 4, 5, "...", 20]);
  });

  test("centers current page with both ellipses in the middle", () => {
    expect(formatSlots(5, 20)).toEqual([1, "...", 4, 5, 6, "...", 20]);
    expect(formatSlots(6, 20)).toEqual([1, "...", 5, 6, 7, "...", 20]);
    expect(formatSlots(16, 20)).toEqual([1, "...", 15, 16, 17, "...", 20]);
  });

  test("keeps a compact window near the end for >7 pages", () => {
    expect(formatSlots(17, 20)).toEqual([1, "...", 16, 17, 18, 19, 20]);
    expect(formatSlots(20, 20)).toEqual([1, "...", 16, 17, 18, 19, 20]);
    expect(formatSlots(5, 8)).toEqual([1, "...", 4, 5, 6, 7, 8]);
  });

  test("handles very large page counts with max 7 unique-keyed slots", () => {
    const slots = buildPaginationSlots(500, 1000);
    expect(slots).toHaveLength(7);
    expect(slots.map((s) => (s.type === "ellipsis" ? "..." : s.page))).toEqual([
      1,
      "...",
      499,
      500,
      501,
      "...",
      1000,
    ]);
    expect(new Set(slots.map((s) => s.key)).size).toBe(slots.length);
  });

  test("clamps out-of-range and invalid pages", () => {
    expect(clampPage(0, 10)).toBe(1);
    expect(clampPage(-5, 10)).toBe(1);
    expect(clampPage(99, 10)).toBe(10);
    expect(clampPage(3.9, 10)).toBe(3);
    expect(clampPage(Number.NaN, 10)).toBe(1);
    expect(clampPage(Number.POSITIVE_INFINITY, 10)).toBe(1);
    expect(formatSlots(99, 20)).toEqual([1, "...", 16, 17, 18, 19, 20]);
    expect(formatSlots(-2, 20)).toEqual([1, 2, 3, 4, 5, "...", 20]);
  });

  test("parseJumpPage trims, clamps, and rejects empty or non-numeric input", () => {
    expect(parseJumpPage("", 20)).toBeNull();
    expect(parseJumpPage("   ", 20)).toBeNull();
    expect(parseJumpPage("abc", 20)).toBeNull();
    expect(parseJumpPage(" 12 ", 20)).toBe(12);
    expect(parseJumpPage("0", 20)).toBe(1);
    expect(parseJumpPage("-3", 20)).toBe(1);
    expect(parseJumpPage("999", 20)).toBe(20);
    expect(parseJumpPage("7.8", 20)).toBe(7);
  });
});
