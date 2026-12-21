import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCheckGuardsArgs } from "../commands/check-guards.ts";
import { checkCodeSource, formatCodeGuardReport, runCodeGuard } from "../lib/code-guard.ts";

describe("code-guard", () => {
  test("no-wait-until catches waitUntil() and ignores comments/strings/opt-out", () => {
    const hits = checkCodeSource("plugins/foo/src/server.ts", "ctx.waitUntil(task());");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.rule).toBe("no-wait-until");

    const clean = checkCodeSource(
      "plugins/foo/src/server.ts",
      '// ctx.waitUntil(task())\nconst msg = "ctx.waitUntil(x)";\n// allow-guard:no-wait-until: test shim\nctx.waitUntil(y);',
    );
    expect(clean).toEqual([]);
  });

  test("no-node-api-in-worker catches static and dynamic Node/bun:sqlite imports", () => {
    const hits = checkCodeSource(
      "plugins/foo/src/server.ts",
      'import { readFileSync } from "node:fs";\nconst db = await import("bun:sqlite");',
    );
    expect(hits.map((h) => h.rule)).toEqual(["no-node-api-in-worker", "no-node-api-in-worker"]);

    const allowed = checkCodeSource(
      "plugins/foo/src/server.ts",
      'import { scrypt } from "node:crypto";\nimport { Buffer } from "node:buffer";',
    );
    expect(allowed).toEqual([]);
  });

  test("no-raw-cache-scope-header catches raw headers and exempts cache-scope.ts", () => {
    const hits = checkCodeSource(
      "plugins/foo/src/routes.ts",
      'c.header("X-Rin-Cache-Scope", "none");\nc.header("x-rin-mirror-deferred", "1");',
    );
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.rule === "no-raw-cache-scope-header")).toBe(true);

    const exempt = checkCodeSource(
      "packages/server/src/middleware/cache-scope.ts",
      'export const CACHE_SCOPE_HEADER = "X-Rin-Cache-Scope";',
    );
    expect(exempt).toEqual([]);
  });

  test("no-island-inner-html flags island files only and allows opt-out with reason", () => {
    const islandHit = checkCodeSource(
      "plugins/foo/src/island-card.ts",
      "el.innerHTML = html;\nel.insertAdjacentHTML('beforeend', s);",
    );
    expect(islandHit).toHaveLength(2);
    expect(islandHit.every((h) => h.rule === "no-island-inner-html")).toBe(true);

    const nonIsland = checkCodeSource("plugins/foo/src/server.ts", "el.innerHTML = html;");
    expect(nonIsland).toEqual([]);

    const optedOut = checkCodeSource(
      "plugins/foo/src/islands/unlock.ts",
      "// allow-guard:no-island-inner-html: server-sanitized HTML\nprose.innerHTML = html;",
    );
    expect(optedOut).toEqual([]);
  });

  test("no-password-name-attr cannot be suppressed by allow-guard comments", () => {
    const hit = checkCodeSource(
      "plugins/entries/src/Unlock.tsx",
      '// allow-guard:no-password-name-attr: attempt\n<input type="password" name="password" />',
    );
    expect(hit).toHaveLength(1);
    expect(hit[0]?.rule).toBe("no-password-name-attr");

    const vueHit = checkCodeSource(
      "plugins/entries/src/Unlock.vue",
      '<template><input type="password" name="password" /></template>',
    );
    expect(vueHit).toHaveLength(1);
    expect(vueHit[0]?.rule).toBe("no-password-name-attr");
  });

  test("no-svg-html-sanitizer detects passing SVG to sanitizeRenderedHtml", () => {
    const hits = checkCodeSource(
      "plugins/foo/src/ssr.tsx",
      "const safe = sanitizeRenderedHtml(rawSvg);",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.rule).toBe("no-svg-html-sanitizer");

    const ok = checkCodeSource("plugins/foo/src/ssr.tsx", "const safe = sanitizeSvg(rawSvg);");
    expect(ok).toEqual([]);
  });

  test("no-empty-catch catches real empty catches and ignores inline <script> template strings", () => {
    const hit = checkCodeSource("plugins/foo/src/server.ts", "try {\n  run();\n} catch (err) {}");
    expect(hit).toHaveLength(1);
    expect(hit[0]?.rule).toBe("no-empty-catch");
    expect(hit[0]?.line).toBe(3);

    const templateLiteral = checkCodeSource(
      "packages/web-host/src/ssr/Header.tsx",
      'const inline = `(() => { try { localStorage.setItem("k", "v"); } catch {} })();`;',
    );
    expect(templateLiteral).toEqual([]);

    const emptyReason = checkCodeSource(
      "plugins/foo/src/server.ts",
      "// allow-guard:no-empty-catch:   \ntry { run(); } catch {}",
    );
    expect(emptyReason).toHaveLength(1);

    const withReason = checkCodeSource(
      "plugins/foo/src/server.ts",
      "// allow-guard:no-empty-catch: optional storage unavailable\ntry { run(); } catch {}",
    );
    expect(withReason).toEqual([]);

    const inlineComment = checkCodeSource(
      "plugins/foo/src/server.ts",
      "try {\n  run();\n} catch {\n  // Ignore storage quota error\n}",
    );
    expect(inlineComment).toEqual([]);
  });

  test("no-dummy-rate-limit-env flags {} passed to rate limit helpers", () => {
    const hit = checkCodeSource("plugins/foo/src/server.ts", "await checkRateLimit({}, key);");
    expect(hit).toHaveLength(1);
    expect(hit[0]?.rule).toBe("no-dummy-rate-limit-env");

    const ok = checkCodeSource("plugins/foo/src/server.ts", "await checkRateLimit(c.env, key);");
    expect(ok).toEqual([]);
  });

  test("no-bare-ui-style-import and no-tailwind-import are non-suppressible", () => {
    const bare = checkCodeSource(
      "plugins/foo/src/styles.less",
      '/* allow-guard:no-bare-ui-style-import: attempt */\n@import "@openrin/ui/styles/tokens.less";',
    );
    expect(bare).toHaveLength(1);
    expect(bare[0]?.rule).toBe("no-bare-ui-style-import");

    const hostExempt = checkCodeSource(
      "packages/web-host/src/styles/main.less",
      '@import "@openrin/ui/styles/index.less";',
    );
    expect(hostExempt).toEqual([]);

    const tailwind = checkCodeSource(
      "plugins/foo/src/styles.less",
      '/* allow-guard:no-tailwind-import: attempt */\n@import "tailwindcss";',
    );
    expect(tailwind).toHaveLength(1);
    expect(tailwind[0]?.rule).toBe("no-tailwind-import");

    const vueStyle = checkCodeSource(
      "plugins/foo/src/Comp.vue",
      '<template><div /></template>\n<style scoped lang="less">\n@import "tailwindcss";\n</style>',
    );
    expect(vueStyle).toHaveLength(1);
    expect(vueStyle[0]?.rule).toBe("no-tailwind-import");
    expect(vueStyle[0]?.line).toBe(3);
  });

  test("runCodeGuard scans runtime files + worker-hooks.ts + .mjs across scripts/tests", () => {
    const root = mkdtempSync(join(tmpdir(), "rin-code-guard-"));
    try {
      mkdirSync(join(root, "plugins", "demo", "src", "__tests__"), { recursive: true });
      mkdirSync(join(root, "scripts"), { recursive: true });
      writeFileSync(join(root, "plugins", "demo", "src", "ok.ts"), "export const x = 1;\n");
      writeFileSync(
        join(root, "plugins", "demo", "src", "__tests__", "ok.test.ts"),
        'import { readFileSync } from "node:fs";\nexport const t = readFileSync;\n',
      );

      const clean = runCodeGuard(root);
      expect(clean.ok).toBe(true);
      expect(clean.scannedFiles).toBe(1);
      expect(formatCodeGuardReport(clean)).toContain("All guard checks passed");

      writeFileSync(join(root, "worker-hooks.ts"), "export const f = () => ctx.waitUntil(1);\n");
      writeFileSync(join(root, "scripts", "legacy.mjs"), "export default 1;\n");
      const dirty = runCodeGuard(root);
      expect(dirty.ok).toBe(false);
      expect(dirty.violations.map((v) => v.rule).sort()).toEqual(["no-mjs-files", "no-wait-until"]);
      expect(formatCodeGuardReport(dirty)).toContain("violations=2");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("parseCheckGuardsArgs parses --cwd and --json", () => {
    expect(parseCheckGuardsArgs("/repo", [])).toEqual({ cwd: "/repo", json: false });
    expect(parseCheckGuardsArgs("/repo", ["--json", "--cwd", "sub"])).toEqual({
      cwd: "/repo/sub",
      json: true,
    });
    expect(parseCheckGuardsArgs("/repo", ["--cwd=sub"])).toEqual({
      cwd: "/repo/sub",
      json: false,
    });
  });

  test("enforces require-settings-cache-scope and require-route-cache-scope", () => {
    const missingSettings = checkCodeSource(
      "plugins/demo/src/settings.ts",
      'export const s = createJsonSettingsSection({ id: "demo", key: "k", defaults: {} });',
    );
    expect(missingSettings.map((v) => v.rule)).toEqual(["require-settings-cache-scope"]);

    expect(
      checkCodeSource(
        "plugins/demo/src/settings.ts",
        'export const s = createJsonSettingsSection({ id: "demo", key: "k", cacheScope: "none", defaults: {} });',
      ),
    ).toEqual([]);
    expect(
      checkCodeSource(
        "plugins/demo/src/settings.ts",
        'export const s = createJsonSettingsSection({ id: "demo", key: "k", affectsPublicSite: false, defaults: {} });',
      ),
    ).toEqual([]);
    expect(
      checkCodeSource(
        "plugins/demo/src/settings.ts",
        'export const s = createJsonSettingsSection({ id: "demo", key: "k", resolveCacheScope() { return "none"; }, defaults: {} });',
      ),
    ).toEqual([]);

    // Opt-out works with explicit reason
    expect(
      checkCodeSource(
        "plugins/demo/src/settings.ts",
        '// allow-guard:require-settings-cache-scope: legacy test\nexport const s = createJsonSettingsSection({ id: "demo", key: "k", defaults: {} });',
      ),
    ).toEqual([]);

    const missingRoute = checkCodeSource(
      "plugins/demo/src/routes.ts",
      'const app = new Router();\napp.post("/items", (c) => c.json({ ok: true }));',
    );
    expect(missingRoute.map((v) => v.rule)).toEqual(["require-route-cache-scope"]);

    expect(
      checkCodeSource(
        "plugins/demo/src/routes.ts",
        'const app = new Router();\napp.use("*", cacheScopeMiddleware("none"));\napp.post("/items", (c) => c.json({ ok: true }));',
      ),
    ).toEqual([]);
    expect(
      checkCodeSource(
        "plugins/demo/src/routes.ts",
        'const app = new Router();\napp.delete("/items/:id", (c) => { setCacheScope(c, "none"); return c.json({ ok: true }); });',
      ),
    ).toEqual([]);
    // Non-router delete (e.g. Map/bucket) does not trigger
    expect(
      checkCodeSource(
        "plugins/demo/src/routes.ts",
        'const app = new Router();\napp.get("/items", (c) => { map.delete("k"); return c.json({ ok: true }); });',
      ),
    ).toEqual([]);
  });
});
