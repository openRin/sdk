import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertNoBareUiStyleImport,
  isExemptHostStylePath,
  rinCssImportGuardPlugin,
} from "../lib/css-guard.ts";
import { syncPlugins } from "../lib/plugins.ts";

describe("css-guard", () => {
  test("rejects bare @import of @openrin/ui/styles/*.less in string and url() forms", () => {
    const bareCases = [
      '@import "@openrin/ui/styles/tokens.less";',
      "@import '@openrin/ui/styles/index.less';",
      '@import url("@openrin/ui/styles/prose.less");',
      "@import url('@openrin/ui/styles/reset.less');",
      "@import url(@openrin/ui/styles/primitives.less);",
      '@import (less) "@openrin/ui/styles/controls.less";',
      '@import (inline) "@openrin/ui/styles/feedback.less";',
    ];

    for (const source of bareCases) {
      expect(() => assertNoBareUiStyleImport(source, "/repo/plugins/demo/src/styles.less")).toThrow(
        /var\(--rin-\*\)/,
      );
    }
  });

  test("allows (reference) @import of @openrin/ui/styles/*.less", () => {
    const allowedCases = [
      '@import (reference) "@openrin/ui/styles/tokens.less";',
      '@import (less, reference) "@openrin/ui/styles/prose.less";',
      "@import (reference) url('@openrin/ui/styles/index.less');",
    ];

    for (const source of allowedCases) {
      expect(() =>
        assertNoBareUiStyleImport(source, "/repo/plugins/demo/src/styles.less"),
      ).not.toThrow();
    }
  });

  test("ignores commented @import lines and block comments", () => {
    const source = `
      // @import "@openrin/ui/styles/tokens.less";
      /*
       * @import "@openrin/ui/styles/index.less";
       * @import url("@openrin/ui/styles/prose.less");
       */
      .card {
        color: var(--rin-text);
      }
    `;
    expect(() =>
      assertNoBareUiStyleImport(source, "/repo/plugins/demo/src/styles.less"),
    ).not.toThrow();
  });

  test("exempts host packages and generated main.less", () => {
    const bare = '@import "@openrin/ui/styles/index.less";';
    const exemptPaths = [
      "/repo/packages/ui/src/styles/index.less",
      "/repo/packages/web-host/src/styles/main.less",
      "/repo/packages/admin-app/src/styles/main.less",
      "/app/node_modules/@openrin/ui/styles/index.less",
      "/app/node_modules/@openrin/web-host/styles/main.less",
      "/app/node_modules/@openrin/admin-app/styles/main.less",
      "/app/.rin/generated/main.less",
      "C:\\app\\.rin\\generated\\main.less",
    ];

    for (const filePath of exemptPaths) {
      expect(isExemptHostStylePath(filePath)).toBe(true);
      expect(() => assertNoBareUiStyleImport(bare, filePath)).not.toThrow();
    }
  });

  test("Vite plugin checks .less and .vue?vue&type=style transforms and ignores non-style modules", () => {
    const plugin = rinCssImportGuardPlugin();
    const transform =
      typeof plugin.transform === "function" ? plugin.transform : plugin.transform?.handler;
    expect(transform).toBeDefined();

    const invoke = (code: string, id: string) =>
      (transform as (this: unknown, code: string, id: string) => unknown).call({}, code, id);

    const bare = '@import "@openrin/ui/styles/tokens.less";\n.foo { color: var(--rin-text); }';
    expect(() => invoke(bare, "/repo/plugins/demo/src/styles.less")).toThrow(/Disallowed bare/);
    expect(() =>
      invoke(bare, "/repo/plugins/demo/src/Panel.vue?vue&type=style&index=0&scoped=abc&lang.less"),
    ).toThrow(/Disallowed bare/);

    // Exempt host path passes
    expect(invoke(bare, "/repo/packages/web-host/src/styles/main.less")).toBeNull();
    // Non-style TS/Vue script passes
    expect(invoke(bare, "/repo/plugins/demo/src/Panel.vue?vue&type=script&lang.ts")).toBeNull();
    expect(invoke(bare, "/repo/plugins/demo/src/index.ts")).toBeNull();
  });

  test("syncPlugins rejects plugins with bare @openrin/ui/styles imports", async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), "rin-css-guard-sync-"));
    try {
      const pluginDir = join(workspaceRoot, "plugins", "bad-style");
      mkdirSync(pluginDir, { recursive: true });
      writeFileSync(
        join(pluginDir, "rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "bad-style",
          kind: "plugin",
          name: "Bad Style",
          version: "1.0.0",
          server: "./server.ts",
          styles: "./styles.less",
        }),
      );
      writeFileSync(
        join(pluginDir, "server.ts"),
        "export default { id: 'bad-style', apply() {} };\n",
      );
      writeFileSync(
        join(pluginDir, "styles.less"),
        '@import "@openrin/ui/styles/tokens.less";\n.bad { color: var(--rin-text); }\n',
      );

      await expect(
        syncPlugins({
          workspaceRoot,
          rawEnv: "local:./plugins/bad-style",
          appConfig: { plugins: [], lockedPlugins: [] },
        }),
      ).rejects.toThrow(/Disallowed bare @import/);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});
