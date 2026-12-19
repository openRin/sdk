import { describe, expect, test } from "bun:test";
import { RinPluginManifestSchema } from "../schemas/plugins.ts";
import * as v from "../validate.ts";

const baseManifest = {
  manifestVersion: 2 as const,
  id: "demo-plugin",
  kind: "plugin" as const,
  name: "Demo Plugin",
};

describe("RinPluginManifestSchema workerRoutes", () => {
  test("accepts omitted and valid workerRoutes and trims whitespace", () => {
    const omitted = v.safeParse(RinPluginManifestSchema, baseManifest);
    expect(omitted.success).toBe(true);
    if (omitted.success) {
      expect(omitted.output.workerRoutes).toBeUndefined();
    }

    const valid = v.safeParse(RinPluginManifestSchema, {
      ...baseManifest,
      workerRoutes: ["  /moments  ", "/guestbook/entries", "/foo_bar-baz/123"],
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.output.workerRoutes).toEqual([
        "/moments",
        "/guestbook/entries",
        "/foo_bar-baz/123",
      ]);
    }

    const maxAllowed = Array.from({ length: 16 }, (_, i) => `/route-${i}`);
    expect(
      v.safeParse(RinPluginManifestSchema, { ...baseManifest, workerRoutes: maxAllowed }).success,
    ).toBe(true);
  });

  test("rejects traversal, double slashes, spaces, quotes, queries, relative paths, and >16 items", () => {
    const invalidRoutes: string[][] = [
      ["/"],
      ["moments"],
      ["/../admin"],
      ["/foo/../bar"],
      ["/foo//bar"],
      ["//foo"],
      ["/foo bar"],
      ["/foo'bar"],
      ['/foo"bar'],
      ["/foo?a=1"],
      ["/foo#hash"],
      [`/${"a".repeat(120)}`],
      Array.from({ length: 17 }, (_, i) => `/route-${i}`),
    ];

    for (const workerRoutes of invalidRoutes) {
      const res = v.safeParse(RinPluginManifestSchema, {
        ...baseManifest,
        workerRoutes,
      });
      expect(res.success).toBe(false);
    }
  });
});
