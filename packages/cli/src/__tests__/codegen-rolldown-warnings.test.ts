import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build as viteBuild } from "vite";
import { writeGeneratedPluginFiles } from "../lib/plugins-codegen.ts";

describe("CLI codegen Rolldown IMPORT_IS_UNDEFINED guard", () => {
  test("generated worker-entry.ts and ssr-plugins.ts avoid direct namespace property accesses and bundle with zero IMPORT_IS_UNDEFINED warnings", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-codegen-rolldown-test-"));
    try {
      mkdirSync(resolve(ws, "themes/classic"), { recursive: true });
      mkdirSync(resolve(ws, "themes/named"), { recursive: true });
      mkdirSync(resolve(ws, "themes/combined"), { recursive: true });

      await Bun.write(
        resolve(ws, "worker-hooks.ts"),
        "export const hooks = { afterApiMutation: undefined };\n",
      );
      await Bun.write(
        resolve(ws, "themes/classic/index.ts"),
        'export default { id: "classic", Layout: () => null };\n',
      );
      await Bun.write(
        resolve(ws, "themes/classic/meta.ts"),
        'export default { id: "classic", name: "Classic" };\n',
      );
      await Bun.write(
        resolve(ws, "themes/named/index.ts"),
        'export const id = "named";\nexport const Layout = () => null;\n',
      );
      await Bun.write(
        resolve(ws, "themes/named/meta.ts"),
        'export const themeMeta = { id: "named", name: "Named" };\n',
      );
      await Bun.write(
        resolve(ws, "themes/combined/index.ts"),
        'export const meta = { id: "combined", name: "Combined" };\nexport default { id: "combined", Layout: () => null };\n',
      );

      await writeGeneratedPluginFiles(
        ws,
        [
          {
            manifest: {
              manifestVersion: 2,
              id: "classic",
              kind: "theme",
              name: "Classic",
              description: "",
              version: "1.0.0",
              author: "openRin",
              defaultEnabled: true,
              locked: false,
            },
            entryImport: "../../themes/classic/index.ts",
            metaImport: "../../themes/classic/meta.ts",
          },
          {
            manifest: {
              manifestVersion: 2,
              id: "named",
              kind: "theme",
              name: "Named",
              description: "",
              version: "1.1.0",
              author: "openRin",
              defaultEnabled: true,
              locked: false,
            },
            entryImport: "../../themes/named/index.ts",
            metaImport: "../../themes/named/meta.ts",
          },
          {
            manifest: {
              manifestVersion: 2,
              id: "combined",
              kind: "theme",
              name: "Combined",
              description: "",
              version: "1.2.0",
              author: "openRin",
              defaultEnabled: true,
              locked: false,
            },
            entryImport: "../../themes/combined/index.ts",
            metaImport: "../../themes/combined/index.ts",
          },
        ],
        [],
        [],
        { workerHooksModule: "./worker-hooks.ts" },
      );

      const workerEntry = readFileSync(resolve(ws, ".rin/generated/worker-entry.ts"), "utf8");
      const ssrPlugins = readFileSync(resolve(ws, ".rin/generated/ssr-plugins.ts"), "utf8");

      // Must not emit direct namespace property accesses on workerHooks / themeMetaN / themeEntryN
      expect(workerEntry).not.toMatch(/\bworkerHooks\s*\.\s*\w+/);
      expect(workerEntry).not.toMatch(/workerHooks\s+as\s+/);
      expect(workerEntry).toContain('readOptionalExport(workerHooks, "hooks")');
      expect(workerEntry).toContain('readOptionalExport(workerHooks, "siteContextFetcher")');
      expect(workerEntry).toContain('readOptionalExport(workerHooks, "queryParamCacheRoutes")');

      expect(ssrPlugins).not.toMatch(/^import\s+\*\s+as\s+theme/m);
      expect(ssrPlugins).not.toMatch(/\bthemeMeta\d+\s*\.\s*\w+/);
      expect(ssrPlugins).not.toMatch(/\bthemeEntry\d+\s*\.\s*\w+/);
      expect(ssrPlugins).not.toMatch(/themeMeta\d+\s+as\s+/);
      expect(ssrPlugins).not.toMatch(/themeEntry\d+\s+as\s+/);
      expect(ssrPlugins).toContain('import("../../themes/classic/index.ts")');
      expect(ssrPlugins).toContain('import("../../themes/classic/meta.ts")');
      expect(ssrPlugins).toContain("resolveThemeEntry(m)");
      expect(ssrPlugins).toContain("resolveThemeMeta(m)");
      expect(ssrPlugins).toContain("resolveThemeMeta(m, true)");
      expect(workerEntry).not.toContain("./plugin-migrations.ts");
      expect(workerEntry).not.toContain("./feature-manifests.ts");
      expect(workerEntry).toContain("loadThemeMetadata");
      expect(workerEntry).toContain("loadFeatureManifests: loadBundledFeatureManifests");

      // Verify actual Vite 8 / Rolldown bundle emits zero IMPORT_IS_UNDEFINED warnings
      const warnings: Array<{ code?: string; message: string }> = [];
      await viteBuild({
        root: ws,
        logLevel: "silent",
        plugins: [
          {
            name: "stub-web-host",
            resolveId(id) {
              if (id === "@openrin/web-host") return "\0stub-web-host";
              return null;
            },
            load(id) {
              if (id === "\0stub-web-host") {
                return "export function createWorkerHandler(cfg) { return cfg; }\n";
              }
              return null;
            },
          },
        ],
        build: {
          write: false,
          lib: {
            entry: resolve(ws, ".rin/generated/worker-entry.ts"),
            formats: ["es"],
          },
          rolldownOptions: {
            onwarn(warning) {
              warnings.push({ code: warning.code, message: warning.message });
            },
          },
        },
      });

      const importUndefinedWarnings = warnings.filter((w) => w.code === "IMPORT_IS_UNDEFINED");
      expect(importUndefinedWarnings).toEqual([]);

      // Verify lazy runtime resolution of all three theme shapes
      const ssrMod = (await import(resolve(ws, ".rin/generated/ssr-plugins.ts"))) as {
        BUNDLED_THEMES: Array<{
          id: string;
          version?: string;
          load: () => Promise<{ id: string }>;
        }>;
        BUNDLED_THEME_METADATA_LIST: Array<{ id: string; name: string; version?: string }>;
        loadThemeMetadata: () => Promise<Array<{ id: string; name: string; version?: string }>>;
      };
      expect(ssrMod.BUNDLED_THEMES.map((t) => t.id)).toEqual(["classic", "named", "combined"]);
      const loadedThemes = await Promise.all(ssrMod.BUNDLED_THEMES.map((t) => t.load()));
      expect(loadedThemes.map((t) => t.id)).toEqual(["classic", "named", "combined"]);
      const loadedMeta = await ssrMod.loadThemeMetadata();
      expect(
        loadedMeta.map((m) => ({
          id: m.id,
          name: m.name,
          version: m.version,
        })),
      ).toEqual([
        { id: "classic", name: "Classic", version: "1.0.0" },
        { id: "named", name: "Named", version: "1.1.0" },
        { id: "combined", name: "Combined", version: "1.2.0" },
      ]);
      expect(ssrMod.BUNDLED_THEME_METADATA_LIST.map((m) => m.id)).toEqual([
        "classic",
        "named",
        "combined",
      ]);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
