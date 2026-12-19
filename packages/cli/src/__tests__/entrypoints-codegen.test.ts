import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeGeneratedEntrypoints } from "../lib/entrypoints-codegen.ts";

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
});
