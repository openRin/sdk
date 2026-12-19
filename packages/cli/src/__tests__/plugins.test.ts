import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateApiDispatchSource } from "../lib/aot-dispatch-codegen.ts";
import { resolveBuildInfo } from "../lib/plugin-resolve.ts";
import { extractTarGz, parsePluginSpecs, syncPlugins } from "../lib/plugins.ts";
import type { PluginCodegenEntry } from "../lib/plugins-codegen.ts";

function buildTarRecord(name: string, content: Uint8Array): Uint8Array {
  const header = new Uint8Array(512);
  const enc = new TextEncoder();
  header.set(enc.encode(name).subarray(0, 100), 0);
  header.set(enc.encode("0000644\0"), 100);
  header.set(enc.encode("0000000\0"), 108);
  header.set(enc.encode("0000000\0"), 116);
  header.set(enc.encode(`${content.length.toString(8).padStart(11, "0")}\0`), 124);
  header.set(enc.encode("00000000000\0"), 136);
  header.set(enc.encode("        "), 148);
  header[156] = 48; // '0' regular file
  header.set(enc.encode("ustar\0"), 257);
  header.set(enc.encode("00"), 263);

  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i]!;
  header.set(enc.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);

  const paddedLen = Math.ceil(content.length / 512) * 512;
  const out = new Uint8Array(512 + paddedLen);
  out.set(header, 0);
  out.set(content, 512);
  return out;
}

function buildTarGz(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const chunks = Object.entries(files).map(([name, body]) =>
    buildTarRecord(name, enc.encode(body)),
  );
  const eof = new Uint8Array(1024);
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0) + eof.length;
  const tar = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    tar.set(chunk, offset);
    offset += chunk.length;
  }
  tar.set(eof, offset);
  return Bun.gzipSync(tar);
}

describe("RIN_PLUGINS parser and sync", () => {
  test("parses all supported GitHub URL formats, comments, and local paths", () => {
    const specs = parsePluginSpecs(`
      # Community theme
      https://github.com/octo/rin-theme-zen#main
      https://github.com/octo/rin-mod-guestbook@v1.2.0,
      https://github.com/octo/rin-monorepo/tree/release/packages/theme-nord
      https://github.com/octo/rin-pinned/commit/deadbeef1234
      alice/rin-plugin#dev
      local:./fixtures/my-plugin
    `);

    expect(specs).toEqual([
      {
        kind: "github",
        raw: "https://github.com/octo/rin-theme-zen#main",
        owner: "octo",
        repo: "rin-theme-zen",
        ref: "main",
        subpath: undefined,
      },
      {
        kind: "github",
        raw: "https://github.com/octo/rin-mod-guestbook@v1.2.0",
        owner: "octo",
        repo: "rin-mod-guestbook",
        ref: "v1.2.0",
        subpath: undefined,
      },
      {
        kind: "github",
        raw: "https://github.com/octo/rin-monorepo/tree/release/packages/theme-nord",
        owner: "octo",
        repo: "rin-monorepo",
        ref: "release",
        subpath: "packages/theme-nord",
      },
      {
        kind: "github",
        raw: "https://github.com/octo/rin-pinned/commit/deadbeef1234",
        owner: "octo",
        repo: "rin-pinned",
        ref: "deadbeef1234",
        subpath: undefined,
      },
      {
        kind: "github",
        raw: "alice/rin-plugin#dev",
        owner: "alice",
        repo: "rin-plugin",
        ref: "dev",
        subpath: undefined,
      },
      {
        kind: "local",
        raw: "local:./fixtures/my-plugin",
        path: "./fixtures/my-plugin",
      },
    ]);

    expect(() => parsePluginSpecs("https://gitlab.com/a/b#main")).toThrow();
    expect(() => parsePluginSpecs("octo/repo/../../etc#main")).toThrow();
  });

  test("extractTarGz strips top-level folder and blocks path traversal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-tar-test-"));
    try {
      const archive = buildTarGz({
        "repo-main/rin.plugin.json": '{"id":"demo"}',
        "repo-main/src/index.ts": "export default {};",
      });
      await extractTarGz(archive, dir);
      expect(readFileSync(join(dir, "rin.plugin.json"), "utf8")).toBe('{"id":"demo"}');
      expect(readFileSync(join(dir, "src/index.ts"), "utf8")).toBe("export default {};");

      const malicious = buildTarGz({
        "repo-main/../../escape.txt": "bad",
      });
      await expect(extractTarGz(malicious, dir)).rejects.toThrow("Unsafe tar entry path");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncPlugins generates theme + module registries and restores empty stubs", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-sync-ws-"));
    try {
      mkdirSync(resolve(ws, "fixtures/demo-theme/src"), { recursive: true });
      await Bun.write(
        resolve(ws, "fixtures/demo-theme/rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "zen-nord",
          kind: "theme",
          name: "Zen Nord",
          entry: "./src/index.ts",
          meta: "./src/meta.ts",
          styles: "./src/styles.less",
        }),
      );
      await Bun.write(resolve(ws, "fixtures/demo-theme/src/index.ts"), "export default {};\n");
      await Bun.write(
        resolve(ws, "fixtures/demo-theme/src/meta.ts"),
        "export default { id: 'zen-nord' };\n",
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-theme/src/styles.less"),
        "body { color: #111; }\n",
      );

      mkdirSync(resolve(ws, "fixtures/demo-mod/src"), { recursive: true });
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "guestbook",
          kind: "plugin",
          name: "Guestbook",
          description: "Visitor guestbook",
          server: "./src/server.ts",
          ssr: "./src/ssr.ts",
          admin: "./src/admin.ts",
          islands: { Form: "./src/island.ts" },
          styles: "./src/style.css",
          defaultEnabled: true,
        }),
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/src/server.ts"),
        "export default { id: 'guestbook', apply() {} };\n",
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/src/ssr.ts"),
        "export default { id: 'guestbook', apply() {} };\n",
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/src/admin.ts"),
        "export default { id: 'guestbook', apply() {} };\n",
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/src/island.ts"),
        "export default async function mount() {}\n",
      );
      await Bun.write(resolve(ws, "fixtures/demo-mod/src/style.css"), ".gb { padding: 4px; }\n");

      const synced = await syncPlugins({
        rawEnv: "local:./fixtures/demo-theme",
        forcedRawEnv: "local:./fixtures/demo-mod comments",
        workspaceRoot: ws,
      });
      expect(synced.themes).toEqual(["zen-nord"]);
      expect(synced.modules).toEqual(["guestbook"]);
      expect(synced.forcedModules).toEqual(["comments", "guestbook"]);

      const serverTs = readFileSync(resolve(ws, ".rin/generated/server-plugins.ts"), "utf8");
      expect(serverTs).toContain('"guestbook"');
      expect(serverTs).toContain("locked: true");
      expect(serverTs).toContain('FORCED_MODULE_IDS: readonly string[] = ["comments","guestbook"]');
      expect(serverTs).toContain("loadBundledFeatureManifests");
      expect(serverTs).not.toContain("BUNDLED_PLUGIN_MIGRATIONS");
      expect(serverTs).not.toContain('"i18n":');

      const featureManifestsTs = readFileSync(
        resolve(ws, ".rin/generated/feature-manifests.ts"),
        "utf8",
      );
      expect(featureManifestsTs).toContain("BUNDLED_FEATURE_MANIFESTS");
      expect(featureManifestsTs).toContain('"guestbook"');

      const pluginMigrationsTs = readFileSync(
        resolve(ws, ".rin/generated/plugin-migrations.ts"),
        "utf8",
      );
      expect(pluginMigrationsTs).toContain("BUNDLED_PLUGIN_MIGRATIONS");

      const ssrTs = readFileSync(resolve(ws, ".rin/generated/ssr-plugins.ts"), "utf8");
      expect(ssrTs).toContain('"zen-nord"');
      expect(ssrTs).toContain('"guestbook"');

      const islandsTs = readFileSync(resolve(ws, ".rin/generated/islands.ts"), "utf8");
      expect(islandsTs).toContain('"guestbook:Form"');

      const adminGeneratedTs = readFileSync(resolve(ws, ".rin/generated/admin-plugins.ts"), "utf8");
      expect(adminGeneratedTs).toContain("BUNDLED_ADMIN_PLUGINS");
      expect(adminGeneratedTs).toContain('"guestbook"');

      const apiDispatchTs = readFileSync(resolve(ws, ".rin/generated/api-dispatch.ts"), "utf8");
      expect(apiDispatchTs).toContain(
        'API_ALWAYS_ACTIVE_PLUGIN_IDS: readonly string[] = ["guestbook"]',
      );
      expect(apiDispatchTs).toContain('API_CRON_PLUGIN_IDS: readonly string[] = ["guestbook"]');
      expect(apiDispatchTs).toContain('API_QUEUE_PLUGIN_IDS: readonly string[] = ["guestbook"]');
      expect(apiDispatchTs).toContain('const ROUTE_IDS_0: readonly string[] = ["guestbook"];');

      const assetsJson = JSON.parse(
        readFileSync(resolve(ws, ".rin/generated/plugin-assets.json"), "utf8"),
      ) as {
        themes: Record<string, string>;
        modules: Record<string, string>;
        islands: Record<string, string>;
      };
      expect(assetsJson.themes["zen-nord"]).toBe("generated/styles/theme-zen-nord.less");
      expect(assetsJson.modules.guestbook).toBe("generated/styles/plugin-guestbook.css");
      expect(assetsJson.islands["guestbook:Form"]).toBeDefined();
      expect(existsSync(resolve(ws, ".rin/generated/styles/theme-zen-nord.less"))).toBe(true);

      // Duplicate theme ID collision must fail
      await Bun.write(
        resolve(ws, "fixtures/demo-theme/rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "demo-theme",
          kind: "theme",
          name: "Demo Theme",
          entry: "./src/index.ts",
        }),
      );
      await expect(
        syncPlugins({
          rawEnv: "local:./fixtures/demo-theme,local:./fixtures/demo-theme",
          workspaceRoot: ws,
        }),
      ).rejects.toThrow("Duplicate or reserved theme id");

      // Empty env restores clean stub
      const empty = await syncPlugins({ rawEnv: "", forcedRawEnv: "", workspaceRoot: ws });
      expect(empty).toEqual({ themes: [], modules: [], forcedModules: [] });
      expect(existsSync(resolve(ws, ".rin/generated/styles"))).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("syncPlugins resolves appConfig.plugins (npm + workspace) and RIN_BUILTIN_PLUGINS subset", async () => {
    const sdkRoot = resolve(import.meta.dir, "../../../..");
    const ws = mkdtempSync(join(tmpdir(), "rin-builtin-sync-test-"));
    try {
      const { symlinkSync } = await import("node:fs");
      mkdirSync(resolve(ws, "node_modules/@openrin"), { recursive: true });
      for (const p of [
        "plugin-admin-console",
        "plugin-auth",
        "plugin-themes",
        "plugin-renderer-jsx",
        "plugin-modules",
      ]) {
        symlinkSync(resolve(sdkRoot, "packages", p), resolve(ws, "node_modules/@openrin", p));
      }

      const allRes = await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: {
          plugins: [
            "@openrin/plugin-admin-console",
            "@openrin/plugin-auth",
            "@openrin/plugin-themes",
            "@openrin/plugin-renderer-jsx",
            "@openrin/plugin-modules",
          ],
          lockedPlugins: ["admin-console", "auth", "modules"],
        },
      });
      expect(allRes.themes).toEqual([]);
      expect(allRes.modules).toEqual([
        "admin-console",
        "auth",
        "themes",
        "renderer-jsx",
        "modules",
      ]);
      expect(allRes.forcedModules).toEqual(["admin-console", "auth", "modules"]);

      const serverCode = readFileSync(resolve(ws, ".rin/generated/server-plugins.ts"), "utf8");
      expect(serverCode).toContain("@openrin/plugin-auth/server");
      expect(serverCode).toContain(
        'export const DECLARED_BINDINGS: readonly HealthBindingKey[] = ["db"];',
      );
      const adminEntry = readFileSync(resolve(ws, ".rin/generated/admin-entry.ts"), "utf8");
      expect(adminEntry).toContain(
        "mountAdminApp(BUNDLED_ADMIN_PLUGINS, { base: import.meta.env.BASE_URL });",
      );
      const workerEntry = readFileSync(resolve(ws, ".rin/generated/worker-entry.ts"), "utf8");
      expect(workerEntry).toContain("createWorkerHandler");
      expect(workerEntry).toContain("DECLARED_BINDINGS");
      expect(workerEntry).toContain("declaredBindings: DECLARED_BINDINGS");

      const subsetRes = await syncPlugins({
        rawEnv: "",
        builtinRawEnv: "@openrin/plugin-auth,@openrin/plugin-themes",
        workspaceRoot: ws,
      });
      expect(subsetRes.modules).toEqual(["auth", "themes"]);
      const emptyRes = await syncPlugins({
        rawEnv: "",
        builtinRawEnv: "",
        workspaceRoot: ws,
      });
      expect(emptyRes.modules).toEqual([]);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("generateApiDispatchSource handles plugins without serverCapabilities, wildcards, and multi-segment publicReadRoutes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-aot-codegen-test-"));
    try {
      const legacyEntry: PluginCodegenEntry = {
        manifest: {
          manifestVersion: 2,
          id: "demo-mode",
          kind: "plugin",
          name: "Demo Mode",
          description: "",
          version: "2.0.0",
          author: "openRin",
          defaultEnabled: true,
          locked: true,
        },
        serverImport: "./demo/index.ts",
        islandImports: [],
        forced: true,
        community: true,
      };
      const legacyCode = generateApiDispatchSource([legacyEntry]);
      const legacyPath = resolve(dir, "legacy-dispatch.ts");
      await Bun.write(legacyPath, legacyCode);
      const legacyMod = (await import(legacyPath)) as {
        resolveRoutePluginIds: (path: string) => readonly string[];
        API_CRON_PLUGIN_IDS: readonly string[];
        API_QUEUE_PLUGIN_IDS: readonly string[];
        API_ALWAYS_ACTIVE_PLUGIN_IDS: readonly string[];
      };
      expect(legacyMod.resolveRoutePluginIds("/api/v1/plugins/demo-mode/seed")).toEqual([
        "demo-mode",
      ]);
      expect(legacyMod.resolveRoutePluginIds("/api/v1/users")).toEqual(["demo-mode"]);
      expect(legacyMod.API_CRON_PLUGIN_IDS).toEqual(["demo-mode"]);
      expect(legacyMod.API_QUEUE_PLUGIN_IDS).toEqual(["demo-mode"]);
      expect(legacyMod.API_ALWAYS_ACTIVE_PLUGIN_IDS).toEqual(["demo-mode"]);

      const explicitEntry: PluginCodegenEntry = {
        manifest: {
          manifestVersion: 2,
          id: "demo-mode",
          kind: "plugin",
          name: "Demo Mode",
          description: "",
          version: "2.0.0",
          author: "openRin",
          defaultEnabled: true,
          locked: true,
          serverCapabilities: {
            routes: ["*"],
            services: ["cron", "email"],
            publicReadRoutes: ["/v1/plugins/demo-mode/info"],
          },
        },
        serverImport: "./demo/index.ts",
        islandImports: [],
        forced: true,
        community: true,
      };
      const explicitCode = generateApiDispatchSource([explicitEntry]);
      const explicitPath = resolve(dir, "explicit-dispatch.ts");
      await Bun.write(explicitPath, explicitCode);
      const explicitMod = (await import(explicitPath)) as {
        resolveRoutePluginIds: (path: string) => readonly string[];
        isPublicReadPath: (path: string) => boolean;
        API_CRON_PLUGIN_IDS: readonly string[];
        API_EMAIL_PLUGIN_IDS: readonly string[];
        API_ALWAYS_ACTIVE_PLUGIN_IDS: readonly string[];
      };
      expect(explicitMod.resolveRoutePluginIds("/api/v1/plugins/demo-mode/info")).toEqual([
        "demo-mode",
      ]);
      expect(explicitMod.resolveRoutePluginIds("/api/v1/users")).toEqual(["demo-mode"]);
      expect(explicitMod.API_CRON_PLUGIN_IDS).toEqual(["demo-mode"]);
      expect(explicitMod.API_EMAIL_PLUGIN_IDS).toEqual(["demo-mode"]);
      expect(explicitMod.API_ALWAYS_ACTIVE_PLUGIN_IDS).toEqual([]);
      expect(explicitMod.isPublicReadPath("/api/v1/plugins/demo-mode/info")).toBe(true);
      expect(explicitMod.isPublicReadPath("/v1/plugins/demo-mode/info/")).toBe(true);
      expect(explicitMod.isPublicReadPath("/api/v1/plugins/demo-mode/seed")).toBe(false);

      const makePlugin = (id: string, routes: string[]): PluginCodegenEntry => ({
        manifest: {
          manifestVersion: 2,
          id,
          kind: "plugin",
          name: id,
          description: "",
          version: "1.0.0",
          author: "openRin",
          defaultEnabled: true,
          locked: false,
          serverCapabilities: { routes },
        },
        serverImport: `./${id}.ts`,
        islandImports: [],
        forced: false,
        community: false,
      });
      const mergeCode = generateApiDispatchSource([
        makePlugin("entries", ["/v1/entries/featured", "/v1/entries/:slug/meta"]),
        makePlugin("comments", ["/v1/entries/:id/comments"]),
      ]);
      const mergePath = resolve(dir, "merge-dispatch.ts");
      await Bun.write(mergePath, mergeCode);
      const mergeMod = (await import(mergePath)) as {
        resolveRoutePluginIds: (path: string) => readonly string[];
      };
      expect(mergeMod.resolveRoutePluginIds("/api/v1/entries/hello/meta")).toEqual(["entries"]);
      expect(mergeMod.resolveRoutePluginIds("/api/v1/entries/123/comments")).toEqual(["comments"]);
      expect(mergeMod.resolveRoutePluginIds("/api/v1/entries/featured/comments")).toEqual([
        "comments",
        "entries",
      ]);

      const serviceDepCode = generateApiDispatchSource([
        {
          manifest: {
            manifestVersion: 2,
            id: "turnstile",
            kind: "plugin",
            name: "Turnstile",
            description: "",
            version: "1.0.0",
            author: "openRin",
            defaultEnabled: true,
            locked: false,
            serverCapabilities: {
              routes: [],
              providesServices: ["turnstile"],
            },
          },
          serverImport: "./turnstile.ts",
          islandImports: [],
          forced: false,
          community: false,
        },
        {
          manifest: {
            manifestVersion: 2,
            id: "forms",
            kind: "plugin",
            name: "Forms",
            description: "",
            version: "1.0.0",
            author: "openRin",
            defaultEnabled: true,
            locked: false,
            serverCapabilities: {
              routes: ["/v1/forms/submit"],
              requiresServices: ["turnstile"],
            },
          },
          serverImport: "./forms.ts",
          islandImports: [],
          forced: false,
          community: false,
        },
      ]);
      const svcPath = resolve(dir, "svc-dispatch.ts");
      await Bun.write(svcPath, serviceDepCode);
      const svcMod = (await import(svcPath)) as {
        resolveRoutePluginIds: (path: string) => readonly string[];
      };
      expect(svcMod.resolveRoutePluginIds("/api/v1/forms/submit")).toEqual(["forms", "turnstile"]);
      expect(svcMod.resolveRoutePluginIds("/api/v1/other")).toEqual([]);

      const authRolesCode = generateApiDispatchSource([
        {
          manifest: {
            manifestVersion: 2,
            id: "oauth-google",
            kind: "plugin",
            name: "Google OAuth",
            description: "",
            version: "1.0.0",
            author: "openRin",
            defaultEnabled: true,
            locked: false,
            serverCapabilities: {
              routes: [],
              services: ["auth"],
            },
          },
          serverImport: "./oauth-google.ts",
          islandImports: [],
          forced: false,
          community: false,
        },
        {
          manifest: {
            manifestVersion: 2,
            id: "custom-roles",
            kind: "plugin",
            name: "Custom Roles",
            description: "",
            version: "1.0.0",
            author: "openRin",
            defaultEnabled: true,
            locked: false,
            serverCapabilities: {
              routes: [],
              services: ["roles"],
            },
          },
          serverImport: "./custom-roles.ts",
          islandImports: [],
          forced: false,
          community: false,
        },
      ]);
      const authRolesPath = resolve(dir, "auth-roles-dispatch.ts");
      await Bun.write(authRolesPath, authRolesCode);
      const authRolesMod = (await import(authRolesPath)) as {
        resolveRoutePluginIds: (path: string) => readonly string[];
        API_ALWAYS_ACTIVE_PLUGIN_IDS: readonly string[];
      };
      expect(authRolesMod.resolveRoutePluginIds("/api/v1/auth/methods")).toEqual([
        "custom-roles",
        "oauth-google",
      ]);
      expect(authRolesMod.resolveRoutePluginIds("/api/v1/auth/oauth/google")).toEqual([
        "custom-roles",
        "oauth-google",
      ]);
      expect(authRolesMod.resolveRoutePluginIds("/api/v1/site")).toEqual(["custom-roles"]);
      expect(authRolesMod.API_ALWAYS_ACTIVE_PLUGIN_IDS).toEqual(["custom-roles"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("extractTarGz blocks leading ../ traversal before top-level strip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-tar-dotdot-"));
    try {
      const evil = buildTarGz({ "../escape.txt": "pwned" });
      await expect(extractTarGz(evil, dir)).rejects.toThrow("Unsafe tar entry path");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncPlugins derives DECLARED_BINDINGS in canonical order from plugins, wrangler.jsonc, and appConfig", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-bindings-codegen-test-"));
    try {
      mkdirSync(resolve(ws, "plugins/ai-worker/src"), { recursive: true });
      await Bun.write(
        resolve(ws, "plugins/ai-worker/rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "ai-worker",
          kind: "plugin",
          name: "AI Worker",
          server: "./src/server.ts",
          serverCapabilities: {
            routes: ["/v1/ai-worker"],
            services: ["queue"],
            bindings: ["ai", "r2"],
          },
        }),
      );
      await Bun.write(
        resolve(ws, "plugins/ai-worker/src/server.ts"),
        "export default { id: 'ai-worker', apply() {} };\n",
      );
      await Bun.write(
        resolve(ws, "wrangler.jsonc"),
        `{
          "name": "test-app",
          "d1_databases": [{ "binding": "DB", "database_name": "test-db" }],
          "r2_buckets": [{ "binding": "SITE_BUCKET", "bucket_name": "site-mirror" }],
          "analytics_engine_datasets": [{ "binding": "ANALYTICS_ENGINE", "dataset": "ds" }],
          "send_email": [{ "name": "MY_MAILER" }]
          // Commented-out bindings must be ignored:
          // "images": { "binding": "IMAGES" }
        }`,
      );

      await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: {
          plugins: ["plugins/ai-worker"],
          bindings: ["rateLimiter"],
        },
      });

      const serverTs = readFileSync(resolve(ws, ".rin/generated/server-plugins.ts"), "utf8");
      expect(serverTs).toContain(
        'export const DECLARED_BINDINGS: readonly HealthBindingKey[] = ["db","r2","siteMirror","queue","rateLimiter","ai","analyticsEngine","email"];',
      );
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("syncPlugins emits enhancer-core without prose plugins and enhancer with entries or proseEnhancer: true", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-enhancer-codegen-test-"));
    try {
      const writeStubPlugin = async (id: string) => {
        mkdirSync(resolve(ws, `plugins/${id}/src`), { recursive: true });
        await Bun.write(
          resolve(ws, `plugins/${id}/rin.plugin.json`),
          JSON.stringify({
            manifestVersion: 2,
            id,
            kind: "plugin",
            name: id,
            server: "./src/server.ts",
          }),
        );
        await Bun.write(
          resolve(ws, `plugins/${id}/src/server.ts`),
          `export default { id: ${JSON.stringify(id)}, apply() {} };\n`,
        );
      };

      await writeStubPlugin("stats");
      await writeStubPlugin("entries");

      // Non-prose app -> enhancer-core, no prose-preview entry
      await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: { plugins: ["plugins/stats"] },
      });
      expect(readFileSync(resolve(ws, ".rin/generated/enhancer.ts"), "utf8")).toBe(
        'import "@openrin/web-host/client/enhancer-core";\n',
      );
      expect(existsSync(resolve(ws, ".rin/generated/prose-preview.ts"))).toBe(false);

      // Explicit proseEnhancer: true overrides auto-detection
      await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: { plugins: ["plugins/stats"], proseEnhancer: true },
      });
      expect(readFileSync(resolve(ws, ".rin/generated/enhancer.ts"), "utf8")).toBe(
        'import "@openrin/web-host/client/enhancer";\n',
      );
      expect(readFileSync(resolve(ws, ".rin/generated/prose-preview.ts"), "utf8")).toBe(
        'export { enhanceProseContainer } from "@openrin/web-host/client/prose-preview";\n',
      );

      // Bundled "entries" plugin auto-enables full prose enhancer
      await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: { plugins: ["plugins/stats", "plugins/entries"] },
      });
      expect(readFileSync(resolve(ws, ".rin/generated/enhancer.ts"), "utf8")).toBe(
        'import "@openrin/web-host/client/enhancer";\n',
      );
      expect(readFileSync(resolve(ws, ".rin/generated/prose-preview.ts"), "utf8")).toBe(
        'export { enhanceProseContainer } from "@openrin/web-host/client/prose-preview";\n',
      );

      // Explicit proseEnhancer: false forces enhancer-core and removes prose-preview entry
      await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: { plugins: ["plugins/entries"], proseEnhancer: false },
      });
      expect(readFileSync(resolve(ws, ".rin/generated/enhancer.ts"), "utf8")).toBe(
        'import "@openrin/web-host/client/enhancer-core";\n',
      );
      expect(existsSync(resolve(ws, ".rin/generated/prose-preview.ts"))).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("syncPlugins supports bare-specifier workerHooksModule, npm theme imports, pluginResolveFrom, and BUNDLED_BUILD_INFO", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-preset-codegen-test-"));
    const prevRinVersion = process.env.RIN_VERSION;
    const cliPkg = JSON.parse(
      readFileSync(resolve(import.meta.dir, "../../package.json"), "utf8"),
    ) as { version: string };
    try {
      await Bun.write(
        resolve(ws, "package.json"),
        JSON.stringify({ name: "my-blog", version: "2.3.4" }),
      );
      process.env.RIN_VERSION = "rc";

      // 1) Without @openrin/preset-blog: falls back to root package.json + @openrin/cli
      await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: {
          workerHooksModule: "./worker-hooks.ts",
        },
      });
      const workerRel = readFileSync(resolve(ws, ".rin/generated/worker-entry.ts"), "utf8");
      expect(workerRel).toContain('import * as workerHooks from "../../worker-hooks.ts";');
      expect(workerRel).toContain("BUNDLED_BUILD_INFO");
      expect(workerRel).toContain("buildInfo: BUNDLED_BUILD_INFO,");

      const serverFallback = readFileSync(resolve(ws, ".rin/generated/server-plugins.ts"), "utf8");
      const fallbackMatch = serverFallback.match(
        /export const BUNDLED_BUILD_INFO = (\{.*\}) as const;/,
      );
      expect(fallbackMatch).not.toBeNull();
      const fallbackInfo = JSON.parse(fallbackMatch![1]!) as {
        sdkVersion: string;
        appVersion: string;
        releasePackage: string;
        releaseChannel: string | null;
        builtAt: string;
      };
      expect(fallbackInfo.sdkVersion).toBe(cliPkg.version);
      expect(fallbackInfo.appVersion).toBe("2.3.4");
      expect(fallbackInfo.releasePackage).toBe("@openrin/cli");
      expect(fallbackInfo.releaseChannel).toBe("rc");
      expect(Number.isNaN(Date.parse(fallbackInfo.builtAt))).toBe(false);

      // 2) With @openrin/preset-blog + transitive npm theme & bare-specifier workerHooksModule
      const presetDir = resolve(ws, "node_modules/@openrin/preset-blog");
      const themeDir = resolve(presetDir, "node_modules/@openrin/theme-classic");
      mkdirSync(resolve(themeDir, "dist"), { recursive: true });
      await Bun.write(
        resolve(presetDir, "package.json"),
        JSON.stringify({ name: "@openrin/preset-blog", version: "3.1.0-alpha.2" }),
      );
      await Bun.write(
        resolve(themeDir, "package.json"),
        JSON.stringify({
          name: "@openrin/theme-classic",
          version: "3.1.0-alpha.2",
          exports: {
            ".": "./dist/index.js",
            "./meta": "./dist/meta.js",
            "./rin.plugin.json": "./rin.plugin.json",
          },
        }),
      );
      await Bun.write(
        resolve(themeDir, "rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "classic",
          kind: "theme",
          name: "Classic",
          entry: "./dist/index.js",
          meta: "./dist/meta.js",
        }),
      );
      await Bun.write(resolve(themeDir, "dist/index.js"), "export default {};\n");
      await Bun.write(resolve(themeDir, "dist/meta.js"), "export default { id: 'classic' };\n");

      delete process.env.RIN_VERSION;
      const presetRes = await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: {
          pluginResolveFrom: "@openrin/preset-blog",
          plugins: ["@openrin/theme-classic"],
          workerHooksModule: "@openrin/preset-blog/worker-hooks",
        },
      });
      expect(presetRes.themes).toEqual(["classic"]);

      const workerBare = readFileSync(resolve(ws, ".rin/generated/worker-entry.ts"), "utf8");
      expect(workerBare).toContain(
        'import * as workerHooks from "@openrin/preset-blog/worker-hooks";',
      );
      expect(workerBare).toContain("buildInfo: BUNDLED_BUILD_INFO,");

      const ssrBare = readFileSync(resolve(ws, ".rin/generated/ssr-plugins.ts"), "utf8");
      expect(ssrBare).not.toContain('import * as themeEntry0 from "@openrin/theme-classic";');
      expect(ssrBare).not.toContain('import * as themeMeta0 from "@openrin/theme-classic/meta";');
      expect(ssrBare).toContain('import("@openrin/theme-classic")');
      expect(ssrBare).toContain('import("@openrin/theme-classic/meta")');

      const serverPreset = readFileSync(resolve(ws, ".rin/generated/server-plugins.ts"), "utf8");
      const presetMatch = serverPreset.match(
        /export const BUNDLED_BUILD_INFO = (\{.*\}) as const;/,
      );
      expect(presetMatch).not.toBeNull();
      const presetInfo = JSON.parse(presetMatch![1]!) as {
        sdkVersion: string;
        appVersion: string;
        releasePackage: string;
        releaseChannel: string | null;
      };
      expect(presetInfo.sdkVersion).toBe(cliPkg.version);
      expect(presetInfo.appVersion).toBe("3.1.0-alpha.2");
      expect(presetInfo.releasePackage).toBe("@openrin/preset-blog");
      expect(presetInfo.releaseChannel).toBeNull();
    } finally {
      if (prevRinVersion === undefined) {
        delete process.env.RIN_VERSION;
      } else {
        process.env.RIN_VERSION = prevRinVersion;
      }
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("generateApiDispatchSource activates services:['notifier'] plugins in API_QUEUE_PLUGIN_IDS", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-aot-notifier-queue-"));
    try {
      const code = generateApiDispatchSource([
        {
          manifest: {
            manifestVersion: 2,
            id: "comments",
            kind: "plugin",
            name: "Comments",
            description: "",
            version: "1.0.0",
            author: "openRin",
            defaultEnabled: true,
            locked: false,
            serverCapabilities: {
              routes: ["/v1/comments"],
              services: ["notifier"],
            },
          },
          serverImport: "./comments.ts",
          islandImports: [],
          forced: false,
          community: false,
        },
        {
          manifest: {
            manifestVersion: 2,
            id: "plain-routes",
            kind: "plugin",
            name: "Plain Routes",
            description: "",
            version: "1.0.0",
            author: "openRin",
            defaultEnabled: true,
            locked: false,
            serverCapabilities: {
              routes: ["/v1/plain"],
            },
          },
          serverImport: "./plain.ts",
          islandImports: [],
          forced: false,
          community: false,
        },
      ]);
      const outPath = resolve(dir, "notifier-dispatch.ts");
      await Bun.write(outPath, code);
      const mod = (await import(outPath)) as {
        resolveRoutePluginIds: (path: string) => readonly string[];
        API_QUEUE_PLUGIN_IDS: readonly string[];
      };
      expect(mod.API_QUEUE_PLUGIN_IDS).toEqual(["comments"]);
      expect(mod.resolveRoutePluginIds("/api/v1/admin/notifications/meta")).toEqual(["comments"]);
      expect(mod.resolveRoutePluginIds("/api/v1/plain")).toEqual(["plain-routes"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncPlugins prefers sibling package.json version over stale rin.plugin.json version for plugins and themes", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-plugin-version-test-"));
    try {
      await Bun.write(
        resolve(ws, "package.json"),
        JSON.stringify({ name: "ver-test-app", version: "0.1.0" }),
      );

      // 1) Plugin with sibling package.json version 1.2.3-rc.1 and stale manifest version 1.0.0
      const pkgPluginDir = resolve(ws, "plugins/auth-demo");
      mkdirSync(resolve(pkgPluginDir, "src"), { recursive: true });
      await Bun.write(
        resolve(pkgPluginDir, "package.json"),
        JSON.stringify({ name: "@openrin/plugin-auth-demo", version: "1.2.3-rc.1" }),
      );
      await Bun.write(
        resolve(pkgPluginDir, "rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "auth-demo",
          kind: "plugin",
          name: "Auth Demo",
          version: "1.0.0",
          server: "./src/server.ts",
        }),
      );
      await Bun.write(
        resolve(pkgPluginDir, "src/server.ts"),
        "export default { id: 'auth-demo' };\n",
      );

      // 2) Plugin without sibling package.json falls back to rin.plugin.json version
      const fallbackPluginDir = resolve(ws, "plugins/no-pkg");
      mkdirSync(resolve(fallbackPluginDir, "src"), { recursive: true });
      await Bun.write(
        resolve(fallbackPluginDir, "rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "no-pkg",
          kind: "plugin",
          name: "No Pkg",
          version: "0.9.5",
          server: "./src/server.ts",
        }),
      );
      await Bun.write(
        resolve(fallbackPluginDir, "src/server.ts"),
        "export default { id: 'no-pkg' };\n",
      );

      // 3) Theme with sibling package.json version 2.4.0-alpha.5 and stale manifest version 1.0.0
      const themeDir = resolve(ws, "plugins/demo-theme");
      mkdirSync(resolve(themeDir, "src"), { recursive: true });
      await Bun.write(
        resolve(themeDir, "package.json"),
        JSON.stringify({ name: "@openrin/theme-demo", version: "2.4.0-alpha.5" }),
      );
      await Bun.write(
        resolve(themeDir, "rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "demo-theme",
          kind: "theme",
          name: "Demo Theme",
          version: "1.0.0",
          entry: "./src/index.ts",
        }),
      );
      await Bun.write(
        resolve(themeDir, "src/index.ts"),
        "export const themeMeta = { id: 'demo-theme', name: 'Demo Theme', version: '1.0.0' };\nexport default {};\n",
      );

      await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: {
          plugins: ["plugins/auth-demo", "plugins/no-pkg", "plugins/demo-theme"],
        },
      });

      const serverPluginsTs = readFileSync(resolve(ws, ".rin/generated/server-plugins.ts"), "utf8");
      expect(serverPluginsTs).toContain('"id":"auth-demo"');
      expect(serverPluginsTs).toContain('"version":"1.2.3-rc.1"');
      expect(serverPluginsTs).not.toContain(
        '"id":"auth-demo","name":"Auth Demo","description":"","version":"1.0.0"',
      );
      expect(serverPluginsTs).toContain('"id":"no-pkg"');
      expect(serverPluginsTs).toContain('"version":"0.9.5"');

      const ssrPluginsTs = readFileSync(resolve(ws, ".rin/generated/ssr-plugins.ts"), "utf8");
      expect(ssrPluginsTs).toContain('id: "demo-theme", version: "2.4.0-alpha.5"');
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("syncPlugins warns and skips community plugin whose ID collides with a built-in plugin", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-dup-community-plugin-test-"));
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      mkdirSync(resolve(ws, "plugins/oauth-oidc/src"), { recursive: true });
      await Bun.write(
        resolve(ws, "plugins/oauth-oidc/rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "oauth-oidc",
          kind: "plugin",
          name: "Built-in OAuth OIDC",
          server: "./src/server.ts",
          styles: "./src/style.css",
        }),
      );
      await Bun.write(
        resolve(ws, "plugins/oauth-oidc/src/server.ts"),
        "export default { id: 'oauth-oidc', builtin: true };\n",
      );
      await Bun.write(
        resolve(ws, "plugins/oauth-oidc/src/style.css"),
        ".builtin-oauth { color: inherit; }\n",
      );

      mkdirSync(resolve(ws, "fixtures/community-oidc/src"), { recursive: true });
      await Bun.write(
        resolve(ws, "fixtures/community-oidc/rin.plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "oauth-oidc",
          kind: "plugin",
          name: "Community OAuth OIDC",
          server: "./src/server.ts",
          styles: "./src/style.css",
        }),
      );
      await Bun.write(
        resolve(ws, "fixtures/community-oidc/src/server.ts"),
        "export default { id: 'oauth-oidc', community: true };\n",
      );
      await Bun.write(
        resolve(ws, "fixtures/community-oidc/src/style.css"),
        ".community-oauth { color: red; }\n",
      );

      const res = await syncPlugins({
        rawEnv: "local:./fixtures/community-oidc",
        workspaceRoot: ws,
        appConfig: { plugins: ["plugins/oauth-oidc"] },
      });

      expect(res.modules).toEqual(["oauth-oidc"]);
      expect(
        warnings.some((w) =>
          w.includes('Skipping community plugin "local:./fixtures/community-oidc"'),
        ),
      ).toBe(true);
      const serverTs = readFileSync(resolve(ws, ".rin/generated/server-plugins.ts"), "utf8");
      expect(serverTs).toContain("plugins/oauth-oidc/src/server.ts");
      expect(serverTs).not.toContain("fixtures/community-oidc");
      const wrapperCss = readFileSync(
        resolve(ws, ".rin/generated/styles/plugin-oauth-oidc.css"),
        "utf8",
      );
      expect(wrapperCss).toContain("plugins/oauth-oidc/src/style.css");
      expect(wrapperCss).not.toContain("fixtures/community-oidc");
    } finally {
      console.warn = origWarn;
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("resolveBuildInfo resolves commitSha from RIN_COMMIT_SHA, preset-blog rinCommitSha, and skips CI env SHA for external node_modules preset", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-build-info-sha-test-"));
    const savedEnv = {
      RIN_COMMIT_SHA: process.env.RIN_COMMIT_SHA,
      GITHUB_SHA: process.env.GITHUB_SHA,
      CF_PAGES_COMMIT_SHA: process.env.CF_PAGES_COMMIT_SHA,
      WORKERS_CI_COMMIT_SHA: process.env.WORKERS_CI_COMMIT_SHA,
    };
    try {
      delete process.env.RIN_COMMIT_SHA;
      delete process.env.GITHUB_SHA;
      delete process.env.CF_PAGES_COMMIT_SHA;
      delete process.env.WORKERS_CI_COMMIT_SHA;

      await Bun.write(
        resolve(ws, "package.json"),
        JSON.stringify({ name: "my-blog", version: "1.2.0-dev" }),
      );

      // 1) Explicit RIN_COMMIT_SHA wins and normalizes to 7 lowercase hex chars
      process.env.RIN_COMMIT_SHA = "57CA06CBED1A6AB206DDFFC8C83B46FEC778DCEA";
      process.env.GITHUB_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      expect(resolveBuildInfo(ws).commitSha).toBe("57ca06c");

      // 2) Without external preset-blog, falls back to GITHUB_SHA
      delete process.env.RIN_COMMIT_SHA;
      expect(resolveBuildInfo(ws).commitSha).toBe("aaaaaaa");

      // 3) With external node_modules @openrin/preset-blog WITHOUT rinCommitSha, ignores unrelated GITHUB_SHA
      const presetDir = resolve(ws, "node_modules/@openrin/preset-blog");
      mkdirSync(presetDir, { recursive: true });
      await Bun.write(
        resolve(presetDir, "package.json"),
        JSON.stringify({ name: "@openrin/preset-blog", version: "1.2.0-dev" }),
      );
      const externalNoSha = resolveBuildInfo(ws);
      expect(externalNoSha.appVersion).toBe("1.2.0-dev");
      expect(externalNoSha.commitSha).toBeUndefined();

      // 4) With external node_modules @openrin/preset-blog WITH rinCommitSha, uses normalized rinCommitSha
      await Bun.write(
        resolve(presetDir, "package.json"),
        JSON.stringify({
          name: "@openrin/preset-blog",
          version: "1.2.0-dev",
          rinCommitSha: "DEADBEEF1234567",
        }),
      );
      const externalWithSha = resolveBuildInfo(ws);
      expect(externalWithSha.appVersion).toBe("1.2.0-dev");
      expect(externalWithSha.commitSha).toBe("deadbee");

      // 5) Explicit RIN_COMMIT_SHA still overrides preset-blog rinCommitSha
      process.env.RIN_COMMIT_SHA = "1234567890abcdef";
      expect(resolveBuildInfo(ws).commitSha).toBe("1234567");
    } finally {
      for (const [key, val] of Object.entries(savedEnv)) {
        if (val === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = val;
        }
      }
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("syncPlugins collects and deduplicates workerRoutes into plugin-assets.json", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-worker-routes-test-"));
    try {
      const writePlugin = async (id: string, workerRoutes?: string[]) => {
        mkdirSync(resolve(ws, `plugins/${id}/src`), { recursive: true });
        await Bun.write(
          resolve(ws, `plugins/${id}/rin.plugin.json`),
          JSON.stringify({
            manifestVersion: 2,
            id,
            kind: "plugin",
            name: id,
            server: "./src/server.ts",
            ...(workerRoutes ? { workerRoutes } : {}),
          }),
        );
        await Bun.write(
          resolve(ws, `plugins/${id}/src/server.ts`),
          `export default { id: ${JSON.stringify(id)}, apply() {} };\n`,
        );
      };

      await writePlugin("alpha", ["/alpha", "/shared/path"]);
      await writePlugin("beta", ["/shared/path", "/beta/feed"]);
      await writePlugin("gamma");

      await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: { plugins: ["plugins/alpha", "plugins/beta", "plugins/gamma"] },
      });

      const withRoutes = JSON.parse(
        readFileSync(resolve(ws, ".rin/generated/plugin-assets.json"), "utf8"),
      ) as { workerRoutes?: string[] };
      expect(withRoutes.workerRoutes).toEqual(["/alpha", "/shared/path", "/beta/feed"]);

      await syncPlugins({
        rawEnv: "",
        workspaceRoot: ws,
        appConfig: { plugins: ["plugins/gamma"] },
      });
      const withoutRoutes = JSON.parse(
        readFileSync(resolve(ws, ".rin/generated/plugin-assets.json"), "utf8"),
      ) as { workerRoutes?: string[] };
      expect(withoutRoutes.workerRoutes).toBeUndefined();
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
