import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeGeneratedEntrypoints } from "../lib/entrypoints-codegen.ts";
import { buildFeatureManifestsSource } from "../lib/plugins-codegen-ssr.ts";

describe("writeGeneratedEntrypoints admin-index.html parity", () => {
  test("includes dark-mode + cached favicon bootstrap script matching admin-app/index.html", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-entrypoints-test-"));
    try {
      await writeGeneratedEntrypoints(dir, dir, { adminTitle: "Test Admin" } as never, []);
      const generatedHtml = readFileSync(join(dir, "admin-index.html"), "utf8");
      const canonicalHtml = readFileSync(
        resolve(import.meta.dir, "../../../admin-app/index.html"),
        "utf8",
      );

      expect(generatedHtml).toContain("<title>Test Admin</title>");
      expect(generatedHtml).toContain('localStorage.getItem("rin-theme-mode")');
      expect(generatedHtml).toContain('localStorage.getItem("rin-site-favicon")');
      expect(generatedHtml).toContain('data-cfasync="false"');
      expect(generatedHtml).toContain("maxTouchPoints");

      const extractScript = (html: string) =>
        html.match(/<script data-cfasync="false">[\s\S]*?<\/script>/)?.[0] ?? "";
      expect(extractScript(generatedHtml)).toBe(extractScript(canonicalHtml));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolves enhancer.ts from manifest usesProseEnhancer with legacy fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-prose-flag-test-"));
    try {
      await writeGeneratedEntrypoints(dir, dir, {} as never, [
        { id: "custom-prose", usesProseEnhancer: true },
      ]);
      expect(readFileSync(join(dir, "enhancer.ts"), "utf8")).toContain(
        '@openrin/web-host/client/enhancer"',
      );

      await writeGeneratedEntrypoints(dir, dir, {} as never, [
        { id: "entries", usesProseEnhancer: false },
      ]);
      expect(readFileSync(join(dir, "enhancer.ts"), "utf8")).toContain(
        '@openrin/web-host/client/enhancer-core"',
      );

      await writeGeneratedEntrypoints(dir, dir, {} as never, [{ id: "entries" }]);
      expect(readFileSync(join(dir, "enhancer.ts"), "utf8")).toContain(
        '@openrin/web-host/client/enhancer"',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("buildFeatureManifestsSource propagates affectsPublicSite and usesProseEnhancer when defined", () => {
    const source = buildFeatureManifestsSource([
      {
        manifest: {
          manifestVersion: 2,
          id: "admin-tool",
          kind: "plugin",
          name: "Admin Tool",
          description: "",
          version: "1.0.0",
          author: "Test",
          defaultEnabled: true,
          locked: false,
          affectsPublicSite: false,
          usesProseEnhancer: true,
        },
        islandImports: [],
        forced: false,
        community: true,
      },
    ]);
    expect(source).toContain('"affectsPublicSite":false');
    expect(source).toContain('"usesProseEnhancer":true');
  });
});
