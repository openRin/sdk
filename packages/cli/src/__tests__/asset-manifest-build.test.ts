import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Manifest } from "vite";
import { createAssetManifest } from "../commands/build-web.ts";

describe("createAssetManifest", () => {
  test("never puts lazy island or dom chunks into preloads, only eager enhancer & islandsBoot", () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-asset-manifest-test-"));
    try {
      const rinDir = resolve(ws, ".rin");
      const genDir = resolve(rinDir, "generated");
      mkdirSync(genDir, { recursive: true });
      writeFileSync(
        resolve(genDir, "plugin-assets.json"),
        JSON.stringify({
          themes: { classic: "themes/classic.less" },
          modules: { comments: "plugins/comments.less" },
          islands: {
            comments: "plugins/comments/island.ts",
            search: "plugins/search/island.ts",
          },
        }),
      );

      const viteManifest: Manifest = {
        "generated/main.less": { file: "assets/main-111.css", isEntry: true },
        "themes/classic.less": { file: "assets/theme-classic-111.css", isEntry: true },
        "plugins/comments.less": { file: "assets/plugin-comments-111.css", isEntry: true },
        "generated/enhancer.ts": {
          file: "assets/enhancer-111.js",
          isEntry: true,
          imports: ["_shared-enhancer.js"],
          dynamicImports: ["prose-shiki.ts", "prose-mermaid.ts", "prose-katex.ts"],
        },
        "_shared-enhancer.js": { file: "assets/shared-enhancer-111.js" },
        "generated/islands-boot.ts": {
          file: "assets/islandsBoot-111.js",
          isEntry: true,
          imports: ["_boot-helper.js"],
          dynamicImports: ["plugins/comments/island.ts", "plugins/search/island.ts"],
        },
        "_boot-helper.js": { file: "assets/boot-helper-111.js" },
        "plugins/comments/island.ts": {
          file: "assets/island-comments-111.js",
          isDynamicEntry: true,
          imports: ["_dom.js"],
        },
        "plugins/search/island.ts": {
          file: "assets/island-search-111.js",
          isDynamicEntry: true,
          imports: ["_dom.js"],
        },
        "_dom.js": { file: "assets/dom-111.js" },
      };

      const prodManifest = createAssetManifest(viteManifest, rinDir);

      expect(prodManifest.islandPreloads).toEqual({});
      expect(prodManifest.enhancerEntry).toBe("/assets/enhancer-111.js");
      expect(prodManifest.islandsEntry).toBe("/assets/islandsBoot-111.js");
      expect(prodManifest.enhancerPreloads).toEqual([
        "/assets/enhancer-111.js",
        "/assets/shared-enhancer-111.js",
      ]);
      expect(prodManifest.islandsPreloads).toEqual([
        "/assets/islandsBoot-111.js",
        "/assets/boot-helper-111.js",
      ]);

      const allPreloads = [
        ...(prodManifest.enhancerPreloads ?? []),
        ...(prodManifest.islandsPreloads ?? []),
        ...Object.values(prodManifest.islandPreloads).flat(),
      ];
      expect(allPreloads.some((u) => u.includes("island-"))).toBe(false);
      expect(allPreloads.some((u) => u.includes("dom-"))).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
