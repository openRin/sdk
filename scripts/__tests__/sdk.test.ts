import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPublishManifest,
  pruneUnreachableDts,
  rewriteDependencies,
  rewriteExportTarget,
} from "../lib/sdk-manifest.ts";

describe("SDK manifest builder", () => {
  test("rewrites TypeScript, TSX, and Less exports cleanly", () => {
    expect(rewriteExportTarget("./src/index.ts")).toEqual({
      types: "./index.d.ts",
      default: "./index.js",
    });
    expect(rewriteExportTarget("./src/jsx-runtime.ts")).toEqual({
      types: "./jsx-runtime.d.ts",
      default: "./jsx-runtime.js",
    });
    expect(rewriteExportTarget("./src/styles/tokens.less")).toBe("./styles/tokens.less");
  });

  test("resolves workspace:* dependencies to exact pinned versions and strips private/dev fields", () => {
    const publishPkg = buildPublishManifest(
      {
        name: "@openrin/theme-sdk",
        version: "1.0.0",
        description: "Theme SDK",
        sideEffects: false,
        type: "module",
        license: "MIT",
        exports: {
          ".": "./src/index.ts",
          "./jsx-runtime": "./src/jsx-runtime.ts",
        },
        dependencies: {
          "@openrin/contracts": "workspace:*",
          "@openrin/i18n": "workspace:*",
          lucide: "^1.0.0",
        },
      },
      {
        "@openrin/contracts": "1.0.0",
        "@openrin/i18n": "1.2.0",
      },
    );

    expect(publishPkg.dependencies).toEqual({
      "@openrin/contracts": "1.0.0",
      "@openrin/i18n": "1.2.0",
      lucide: "^1.0.0",
    });
    expect(publishPkg.publishConfig).toEqual({ access: "public" });
    expect("private" in publishPkg).toBe(false);
    expect("devDependencies" in publishPkg).toBe(false);
  });

  test("throws when a workspace dependency version is missing", () => {
    expect(() =>
      rewriteDependencies({ "@openrin/unknown": "workspace:*" }, { "@openrin/contracts": "1.0.0" }),
    ).toThrow('Cannot resolve workspace dependency "@openrin/unknown"');
  });

  test("prunes unreachable .d.ts files while preserving transitive export references", () => {
    const dir = mkdtempSync(join(tmpdir(), "sdk-dts-prune-"));
    try {
      mkdirSync(join(dir, "server"), { recursive: true });
      mkdirSync(join(dir, "i18n", "dictionaries"), { recursive: true });
      writeFileSync(join(dir, "server.d.ts"), 'export { helper } from "./server/helper.js";\n');
      writeFileSync(
        join(dir, "server/helper.d.ts"),
        'import type { Foo } from "./types.js";\nexport declare const helper: Foo;\n',
      );
      writeFileSync(join(dir, "server/types.d.ts"), "export type Foo = string;\n");
      writeFileSync(join(dir, "server/internal.d.ts"), "export declare const secret: number;\n");
      writeFileSync(
        join(dir, "i18n/dictionaries/ja.d.ts"),
        'export declare const ja: { a: "あ" };\n',
      );

      const pkg = buildPublishManifest(
        {
          name: "@openrin/plugin-test",
          version: "1.0.0",
          exports: { "./server": "./src/server.ts" },
        },
        {},
      );
      const removed = pruneUnreachableDts(dir, pkg);
      expect(removed).toBe(2);
      expect(existsSync(join(dir, "server.d.ts"))).toBe(true);
      expect(existsSync(join(dir, "server/helper.d.ts"))).toBe(true);
      expect(existsSync(join(dir, "server/types.d.ts"))).toBe(true);
      expect(existsSync(join(dir, "server/internal.d.ts"))).toBe(false);
      expect(existsSync(join(dir, "i18n"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
