/// <reference types="bun" />
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import vue from "@vitejs/plugin-vue";
import { type Plugin, build as viteBuild } from "vite";
import { computeDistTagUpdates, fetchPackageDistTags } from "./lib/dist-tags.ts";
import {
  buildPublishManifest,
  type PublishPackageJson,
  pruneUnreachableDts,
  SDK_PACKAGE_DIRS,
  type SdkPackageDir,
  type SourcePackageJson,
} from "./lib/sdk-manifest.ts";

const WORKSPACE_ROOT = resolve(import.meta.dir, "..");

function runOrThrow(cmd: string[], cwd: string): string {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = proc.stdout.toString();
  const stderr = proc.stderr.toString();
  if (proc.exitCode !== 0) {
    throw new Error(
      `Command failed (${proc.exitCode}): ${cmd.join(" ")}\n${stdout}\n${stderr}`.trim(),
    );
  }
  return stdout;
}

function readSourcePkg(dir: SdkPackageDir): SourcePackageJson {
  const path = resolve(WORKSPACE_ROOT, "packages", dir, "package.json");
  return JSON.parse(readFileSync(path, "utf8")) as SourcePackageJson;
}

function loadWorkspaceVersions(): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const dir of SDK_PACKAGE_DIRS) {
    const pkg = readSourcePkg(dir);
    versions[pkg.name] = pkg.version;
  }
  return versions;
}

function normalizeDtsExtensions(dir: string) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      normalizeDtsExtensions(full);
    } else if (name.endsWith(".d.ts")) {
      const content = readFileSync(full, "utf8");
      const rewritten = content.replace(/(from\s+["']\.[^"']+)\.ts(["'])/g, "$1.js$2");
      if (rewritten !== content) {
        writeFileSync(full, rewritten);
      }
    }
  }
}

async function buildUiPackage(pkgDir: string) {
  const srcRoot = resolve(pkgDir, "src");
  await viteBuild({
    root: pkgDir,
    mode: "production",
    configFile: false,
    logLevel: "warn",
    oxc: { jsx: { development: false } },
    plugins: [vue({ isProduction: true })],
    build: {
      outDir: resolve(pkgDir, "dist"),
      emptyOutDir: true,
      sourcemap: false,
      lib: {
        entry: {
          index: resolve(srcRoot, "index.ts"),
          dom: resolve(srcRoot, "dom.ts"),
          "dom/lightbox": resolve(srcRoot, "dom/lightbox.ts"),
          "dom/table-viewer": resolve(srcRoot, "dom/table-viewer.ts"),
          "dom/blurhash": resolve(srcRoot, "dom/blurhash.ts"),
          clipboard: resolve(srcRoot, "clipboard.ts"),
          "utils/canvas-crop": resolve(srcRoot, "utils/canvas-crop.ts"),
        },
        formats: ["es"],
        fileName: (_format, entryName) => `${entryName}.js`,
      },
      rolldownOptions: {
        external: [
          "vue",
          "lucide",
          "lucide-vue-next",
          "@openrin/contracts",
          "@openrin/contracts/lite",
          "@openrin/jsx",
          "@openrin/jsx/jsx-runtime",
        ],
        output: {
          preserveModules: true,
          preserveModulesRoot: srcRoot,
          entryFileNames: "[name].js",
          minify: true,
          comments: { annotation: true },
        },
      },
    },
  });

  runOrThrow(
    [
      "bun",
      "x",
      "tsc",
      "--runExternalCode",
      "-p",
      "tsconfig.build.json",
      "--sourceMap",
      "false",
      "--declarationMap",
      "false",
    ],
    pkgDir,
  );
  runOrThrow(
    [
      "bun",
      "x",
      "tsc",
      "-p",
      "tsconfig.ssr.json",
      "--sourceMap",
      "false",
      "--declarationMap",
      "false",
    ],
    pkgDir,
  );
  normalizeDtsExtensions(resolve(pkgDir, "dist"));
  cpSync(resolve(pkgDir, "src/styles"), resolve(pkgDir, "dist/styles"), { recursive: true });
}

function toPosixRelative(fromFile: string, toFile: string): string {
  const rel = relative(dirname(fromFile), toFile).replace(/\\/g, "/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function isStyleOnlyChunk(chunk: {
  code: string;
  exports: string[];
  moduleIds: string[];
}): boolean {
  if (chunk.exports.length > 0) return false;
  if (chunk.code.trim() === "") return true;
  return (
    chunk.moduleIds.length > 0 &&
    chunk.moduleIds.every((id) => id.includes("type=style") || /\.(?:less|css)(?:\?|$)/.test(id))
  );
}

function injectChunkCssImports(): Plugin {
  return {
    name: "openrin-inject-chunk-css-imports",
    generateBundle(_options, bundle) {
      const styleOnlyCss = new Map<string, string[]>();
      const chunkCss = new Map<string, Set<string>>();

      for (const item of Object.values(bundle)) {
        if (item.type !== "chunk") continue;
        const cssSet = (item as { viteMetadata?: { importedCss?: Set<string> } }).viteMetadata
          ?.importedCss;
        if (!cssSet || cssSet.size === 0) continue;
        const valid = [...cssSet].filter((cssFile) => cssFile in bundle);
        if (valid.length === 0) continue;
        if (isStyleOnlyChunk(item)) {
          styleOnlyCss.set(item.fileName, valid);
        } else {
          chunkCss.set(item.fileName, new Set(valid));
        }
      }

      if (styleOnlyCss.size > 0) {
        for (const item of Object.values(bundle)) {
          if (item.type !== "chunk" || styleOnlyCss.has(item.fileName)) continue;
          for (const dep of item.imports) {
            const inherited = styleOnlyCss.get(dep);
            if (!inherited) continue;
            let target = chunkCss.get(item.fileName);
            if (!target) {
              target = new Set();
              chunkCss.set(item.fileName, target);
            }
            for (const cssFile of inherited) target.add(cssFile);
          }
        }
      }

      for (const [fileName, cssSet] of chunkCss) {
        const item = bundle[fileName];
        if (!item || item.type !== "chunk") continue;
        const imports = [...cssSet]
          .sort()
          .map((cssFile) => `import ${JSON.stringify(toPosixRelative(fileName, cssFile))};`);
        if (imports.length === 0) continue;
        item.code = `${imports.join("\n")}\n${item.code}`;
      }
    },
  };
}

async function buildAdminUiPackage(pkgDir: string) {
  const srcRoot = resolve(pkgDir, "src");
  const distDir = resolve(pkgDir, "dist");
  await viteBuild({
    root: pkgDir,
    mode: "production",
    configFile: false,
    logLevel: "warn",
    oxc: { jsx: { development: false } },
    plugins: [vue({ isProduction: true }), injectChunkCssImports()],
    css: {
      preprocessorMaxWorkers: 0,
      preprocessorOptions: { less: { math: "parens-division" } },
    },
    build: {
      outDir: distDir,
      emptyOutDir: true,
      sourcemap: false,
      cssCodeSplit: true,
      lib: {
        entry: {
          index: resolve(srcRoot, "index.ts"),
        },
        formats: ["es"],
        fileName: (_format, entryName) => `${entryName}.js`,
      },
      rolldownOptions: {
        external: [
          "vue",
          "vue-router",
          "lucide-vue-next",
          "@openrin/admin-runtime",
          "@openrin/contracts",
          "@openrin/contracts/lite",
          "@openrin/edge-core",
          "@openrin/edge-core/resources",
          "@openrin/plugin-kernel",
          "@openrin/plugin-kernel/schema",
          "@openrin/ui",
        ],
        output: {
          preserveModules: true,
          preserveModulesRoot: srcRoot,
          entryFileNames: "[name].js",
          minify: true,
          comments: { annotation: true },
        },
      },
    },
  });

  runOrThrow(
    [
      "bun",
      "x",
      "tsc",
      "--runExternalCode",
      "-p",
      "tsconfig.build.json",
      "--sourceMap",
      "false",
      "--declarationMap",
      "false",
    ],
    pkgDir,
  );
  normalizeDtsExtensions(distDir);
}

const VUE_PLUGIN_DIRS = new Set<SdkPackageDir>([
  "admin-app",
  "plugin-admin-console",
  "plugin-auth",
  "plugin-oauth-oidc",
  "plugin-turnstile",
  "plugin-themes",
  "plugin-notifications",
  "plugin-modules",
]);

const BUNDLED_PLUGIN_DIRS = new Set<SdkPackageDir>([
  ...VUE_PLUGIN_DIRS,
  "plugin-mcp",
  "plugin-renderer-jsx",
]);

function copyPluginManifest(pkgDir: string, distDir: string) {
  const manifestPath = resolve(pkgDir, "rin.plugin.json");
  if (!existsSync(manifestPath)) return;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  const pkgJsonPath = resolve(pkgDir, "package.json");
  if (existsSync(pkgJsonPath)) {
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { version?: unknown };
    if (typeof pkgJson.version === "string" && pkgJson.version.trim()) {
      manifest.version = pkgJson.version.trim();
    }
  }
  const rewriteRel = (v: unknown) =>
    typeof v === "string" ? v.replace(/^\.\/src\//, "./").replace(/\.(ts|tsx)$/, ".js") : v;
  for (const key of [
    "server",
    "admin",
    "ssr",
    "entry",
    "meta",
    "configSchema",
    "migrations",
    "styles",
  ]) {
    if (key in manifest) manifest[key] = rewriteRel(manifest[key]);
  }
  if (manifest.islands && typeof manifest.islands === "object") {
    const islands: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(manifest.islands as Record<string, unknown>)) {
      islands[k] = rewriteRel(v);
    }
    manifest.islands = islands;
  }
  for (const key of [
    "server",
    "admin",
    "ssr",
    "entry",
    "meta",
    "configSchema",
    "migrations",
    "styles",
  ]) {
    const val = manifest[key];
    if (typeof val === "string" && !existsSync(resolve(distDir, val))) {
      throw new Error(`Missing built plugin entrypoint "${key}": ${resolve(distDir, val)}`);
    }
  }
  writeFileSync(resolve(distDir, "rin.plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

async function buildVueEntriesPackage(
  pkgDir: string,
  sourcePkg: SourcePackageJson,
  hasVue: boolean,
) {
  const entries: Record<string, string> = {};
  for (const target of Object.values(sourcePkg.exports ?? {})) {
    if (typeof target === "string" && (target.endsWith(".ts") || target.endsWith(".tsx"))) {
      const stem = target.replace(/^\.\/src\//, "").replace(/\.(ts|tsx)$/, "");
      entries[stem] = resolve(pkgDir, target);
    }
  }
  const distDir = resolve(pkgDir, "dist");
  await viteBuild({
    root: pkgDir,
    mode: "production",
    configFile: false,
    logLevel: "warn",
    oxc: { jsx: { development: false, runtime: "automatic", importSource: "@openrin/jsx" } },
    plugins: hasVue
      ? [vue({ isProduction: true }), injectChunkCssImports()]
      : [injectChunkCssImports()],
    css: {
      preprocessorMaxWorkers: 0,
      preprocessorOptions: { less: { math: "parens-division" } },
    },
    build: {
      outDir: distDir,
      emptyOutDir: true,
      sourcemap: false,
      cssCodeSplit: true,
      lib: {
        entry: entries,
        formats: ["es"],
        fileName: (_format, entryName) => `${entryName}.js`,
      },
      rolldownOptions: {
        external: [/^vue/, /^lucide/, /^@openrin\//, /^node:/, /^cloudflare:/],
        output: {
          minify: true,
          comments: false,
        },
      },
    },
  });

  const tscArgs = ["bun", "x", "tsc"];
  if (hasVue) tscArgs.push("--runExternalCode");
  tscArgs.push(
    "-p",
    "tsconfig.build.json",
    "--emitDeclarationOnly",
    "--sourceMap",
    "false",
    "--declarationMap",
    "false",
  );
  runOrThrow(tscArgs, pkgDir);
  normalizeDtsExtensions(distDir);
  copyPluginManifest(pkgDir, distDir);
}

async function buildAllSdks() {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevViteUserNodeEnv = process.env.VITE_USER_NODE_ENV;
  process.env.NODE_ENV = "production";
  delete process.env.VITE_USER_NODE_ENV;
  try {
    const workspaceVersions = loadWorkspaceVersions();
    const rootLicense = resolve(WORKSPACE_ROOT, "LICENSE");

    for (const dir of SDK_PACKAGE_DIRS) {
      const pkgDir = resolve(WORKSPACE_ROOT, "packages", dir);
      const distDir = resolve(pkgDir, "dist");
      const sourcePkg = readSourcePkg(dir);
      rmSync(distDir, { recursive: true, force: true });

      if (dir === "ui") {
        await buildUiPackage(pkgDir);
      } else if (dir === "admin-ui") {
        await buildAdminUiPackage(pkgDir);
      } else if (dir === "admin-runtime") {
        runOrThrow(
          [
            "bun",
            "x",
            "tsc",
            "--runExternalCode",
            "-p",
            "tsconfig.build.json",
            "--sourceMap",
            "false",
            "--declarationMap",
            "false",
          ],
          pkgDir,
        );
      } else if (BUNDLED_PLUGIN_DIRS.has(dir)) {
        await buildVueEntriesPackage(pkgDir, sourcePkg, VUE_PLUGIN_DIRS.has(dir));
        if (dir === "admin-app" && existsSync(resolve(pkgDir, "index.html"))) {
          cpSync(resolve(pkgDir, "index.html"), resolve(distDir, "index.html"));
        }
      } else {
        runOrThrow(
          [
            "bun",
            "x",
            "tsc",
            "-p",
            "tsconfig.build.json",
            "--sourceMap",
            "false",
            "--declarationMap",
            "false",
          ],
          pkgDir,
        );
        if (dir === "db") {
          cpSync(resolve(pkgDir, "migrations"), resolve(distDir, "migrations"), {
            recursive: true,
          });
        } else if (dir === "web-host") {
          runOrThrow(
            [
              "bun",
              "x",
              "tsc",
              "-p",
              "tsconfig.client.build.json",
              "--sourceMap",
              "false",
              "--declarationMap",
              "false",
            ],
            pkgDir,
          );
          cpSync(resolve(pkgDir, "src/styles"), resolve(distDir, "styles"), { recursive: true });
        } else if (dir === "cli") {
          const cliJs = resolve(distDir, "cli.js");
          if (existsSync(cliJs)) {
            const code = readFileSync(cliJs, "utf8");
            if (!code.startsWith("#!")) {
              writeFileSync(cliJs, `#!/usr/bin/env bun\n${code}`);
            }
            chmodSync(cliJs, 0o755);
          }
        } else {
          copyPluginManifest(pkgDir, distDir);
        }
      }

      const publishPkg = buildPublishManifest(sourcePkg, workspaceVersions);
      pruneUnreachableDts(distDir, publishPkg);
      writeFileSync(resolve(distDir, "package.json"), `${JSON.stringify(publishPkg, null, 2)}\n`);

      if (existsSync(rootLicense)) {
        cpSync(rootLicense, resolve(distDir, "LICENSE"));
      }
      const pkgReadme = resolve(pkgDir, "README.md");
      if (existsSync(pkgReadme)) {
        cpSync(pkgReadme, resolve(distDir, "README.md"));
      }
      console.log(`Built ${publishPkg.name}@${publishPkg.version} -> packages/${dir}/dist`);
    }
  } finally {
    if (prevNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = prevNodeEnv;
    }
    if (prevViteUserNodeEnv !== undefined) {
      process.env.VITE_USER_NODE_ENV = prevViteUserNodeEnv;
    }
  }
}

function packAllSdks(outDir: string): Record<SdkPackageDir, string> {
  mkdirSync(outDir, { recursive: true });
  const tarballs = {} as Record<SdkPackageDir, string>;
  for (const dir of SDK_PACKAGE_DIRS) {
    const distDir = resolve(WORKSPACE_ROOT, "packages", dir, "dist");
    const filename = runOrThrow(["npm", "pack", "--silent", "--pack-destination", outDir], distDir)
      .trim()
      .split(/\r?\n/)
      .pop()!;
    const fullPath = resolve(outDir, filename);
    const sizeKb = (statSync(fullPath).size / 1024).toFixed(1);
    console.log(`Packed ${filename} (${sizeKb} KiB)`);
    tarballs[dir] = fullPath;
  }
  return tarballs;
}

function linkExternalDeps(consumerNodeModules: string) {
  const rootNodeModules = resolve(WORKSPACE_ROOT, "node_modules");
  for (const dep of [
    "lucide",
    "lucide-vue-next",
    "vue",
    "vue-router",
    "marked",
    "less",
    "vite",
    "@vitejs",
    "wrangler",
    "@types",
    "@cloudflare",
  ]) {
    const src = resolve(rootNodeModules, dep);
    const dest = resolve(consumerNodeModules, dep);
    if (existsSync(src) && !existsSync(dest)) {
      symlinkSync(src, dest, "dir");
    }
  }
}

function assertExportsResolve(pkgRoot: string, pkg: PublishPackageJson) {
  const raw = JSON.stringify(pkg);
  if (raw.includes("workspace:")) {
    throw new Error(`${pkg.name} dist/package.json still contains workspace: protocol`);
  }
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    const paths = typeof target === "string" ? [target] : [target.types, target.default];
    for (const rel of paths) {
      const full = resolve(pkgRoot, rel);
      if (!existsSync(full)) {
        throw new Error(`${pkg.name} export "${subpath}" points to missing file: ${rel}`);
      }
    }
  }
}

function collectFilesByExt(dir: string, ext: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...collectFilesByExt(full, ext));
    } else if (name.endsWith(ext)) {
      out.push(full);
    }
  }
  return out;
}

function assertCssSideEffectsAndImports(pkgRoot: string, pkg: PublishPackageJson) {
  const cssFiles = collectFilesByExt(pkgRoot, ".css");
  if (cssFiles.length === 0) return;

  if (pkg.sideEffects === false) {
    throw new Error(
      `${pkg.name} emits CSS (${cssFiles.map((f) => relative(pkgRoot, f)).join(", ")}) but dist/package.json has sideEffects: false`,
    );
  }

  const importedCss = new Set<string>();
  for (const jsFile of collectFilesByExt(pkgRoot, ".js")) {
    const src = readFileSync(jsFile, "utf8");
    for (const match of src.matchAll(/import\s+["']([^"']+\.css)["']/g)) {
      const spec = match[1];
      if (!spec || !spec.startsWith(".")) continue;
      importedCss.add(resolve(dirname(jsFile), spec));
    }
  }

  for (const cssFile of cssFiles) {
    if (!importedCss.has(cssFile)) {
      throw new Error(
        `${pkg.name} emits ${relative(pkgRoot, cssFile)} in dist/ but no JS module imports it`,
      );
    }
  }
}

function assertNoSourceMaps(dir: string, pkgName: string) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      assertNoSourceMaps(full, pkgName);
    } else if (name.endsWith(".map")) {
      throw new Error(`${pkgName} tarball unexpectedly contains source map: ${full}`);
    }
  }
}

function assertAdminAppRouterBase(adminAppDistDir: string) {
  const mainJsPath = resolve(adminAppDistDir, "main.js");
  const mainJs = readFileSync(mainJsPath, "utf8");
  if (
    !mainJs.includes('"/admin/"') &&
    !mainJs.includes("'/admin/'") &&
    !mainJs.includes("`/admin/`")
  ) {
    throw new Error('@openrin/admin-app dist/main.js must contain default admin base "/admin/"');
  }
  const aliasMatch = mainJs.match(/createWebHistory(?:\s+as\s+([A-Za-z_$][\w$]*))?/);
  const historyFn = aliasMatch?.[1] ?? "createWebHistory";
  const bakedRootRe = new RegExp(`\\b${historyFn}\\s*\\(\\s*["'\`]\\/["'\`]\\s*\\)`);
  if (bakedRootRe.test(mainJs) || /createWebHistory\s*\(\s*["'`]\/["'`]\s*\)/.test(mainJs)) {
    throw new Error('@openrin/admin-app dist/main.js must not bake createWebHistory("/")');
  }
}

async function verifyAllSdks() {
  await buildAllSdks();
  assertAdminAppRouterBase(resolve(WORKSPACE_ROOT, "packages/admin-app/dist"));

  const tmpRoot = mkdtempSync(join(tmpdir(), "openrin-sdk-verify-"));
  try {
    const tarballs = packAllSdks(join(tmpRoot, "tarballs"));
    const consumerDir = join(tmpRoot, "consumer");
    const scopeDir = join(consumerDir, "node_modules", "@openrin");
    mkdirSync(scopeDir, { recursive: true });
    linkExternalDeps(join(consumerDir, "node_modules"));

    for (const dir of SDK_PACKAGE_DIRS) {
      const pkgDest = join(scopeDir, dir);
      mkdirSync(pkgDest, { recursive: true });
      runOrThrow(["tar", "-xzf", tarballs[dir], "--strip-components=1", "-C", pkgDest], tmpRoot);
      const pkg = JSON.parse(
        readFileSync(join(pkgDest, "package.json"), "utf8"),
      ) as PublishPackageJson;
      assertExportsResolve(pkgDest, pkg);
      assertCssSideEffectsAndImports(pkgDest, pkg);
      assertNoSourceMaps(pkgDest, pkg.name);
    }
    const srcDbMigrations = readdirSync(resolve(WORKSPACE_ROOT, "packages/db/migrations")).filter(
      (f) => f.endsWith(".sql"),
    );
    if (srcDbMigrations.length === 0) {
      throw new Error("packages/db/migrations contains no .sql files");
    }
    for (const sqlFile of srcDbMigrations) {
      if (!existsSync(join(scopeDir, "db/migrations", sqlFile))) {
        throw new Error(`@openrin/db tarball is missing migrations/${sqlFile}`);
      }
    }

    writeFileSync(
      join(consumerDir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ESNext",
            module: "ESNext",
            moduleResolution: "bundler",
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            jsx: "react-jsx",
            jsxImportSource: "@openrin/jsx",
            types: ["node", "@cloudflare/workers-types"],
          },
          include: ["check.tsx"],
        },
        null,
        2,
      ),
    );

    writeFileSync(
      join(consumerDir, "check.tsx"),
      `import type { ThemeMetadata } from "@openrin/contracts/lite";
import { Router } from "@openrin/contracts/router";
import { v } from "@openrin/contracts";
import { renderHtmlDocument } from "@openrin/jsx";
import { chunkArray, sql } from "@openrin/db";
import { BUNDLED_MIGRATIONS, splitSqlStatements } from "@openrin/db/migrations";
import { createKernel } from "@openrin/plugin-kernel";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { LiveEngineService } from "@openrin/edge-core/live";
import { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { createTranslator } from "@openrin/i18n";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { renderMarkdownEdgeFallback } from "@openrin/markdown";
import { renderMarkdownBrowser } from "@openrin/markdown/browser";
import { defineTheme } from "@openrin/theme-sdk";
import { RinButton, type RinDropdownMenuItem } from "@openrin/ui";
import { Column, Text } from "@openrin/ui/ssr";
import { el } from "@openrin/ui/dom";
import { openLightbox } from "@openrin/ui/lightbox";
import { copyToClipboard } from "@openrin/ui/clipboard";
import { hasPermission } from "@openrin/core";
import { ServerPluginHost } from "@openrin/server";
import { coreApi } from "@openrin/admin-runtime";
import { AdminBatchBar } from "@openrin/admin-ui";

const meta: ThemeMetadata = {
  id: "verify-theme",
  name: "Verify",
  version: "1.0.0",
  description: "Verification theme",
  settingsSchema: [],
};

const StubPage = () => <Text>ok</Text>;

const theme = defineTheme({
  ...meta,
  Layout: ({ children }) => <Column>{children}</Column>,
  pages: {
    Home: StubPage,
    Entry: StubPage,
    Archive: StubPage,
    Tags: StubPage,
    TagDetail: StubPage,
    Moments: StubPage,
    Friends: StubPage,
    Search: StubPage,
    NotFound: StubPage,
  },
});

const serverPlugin = defineServerPlugin({
  id: "verify-mod",
  apply() {},
});
const kernel = createKernel();
if (!serverPlugin.id || !kernel) throw new Error("plugin-kernel failed");
const _edgeRefs = [new LiveEngineService(), new ResourceRuntimeService()];
if (_edgeRefs.length !== 2) throw new Error("edge-core failed");

const app = new Router();
app.get("/ping", (c) => c.json({ ok: true }));

const parsed = v.safeParse(v.object({ ok: v.boolean() }), { ok: true });
if (!parsed.success) throw new Error("validator failed");

const q = sql\`SELECT 1 WHERE id = \${42}\`;
if (!q.text.includes("?") || q.params[0] !== 42 || chunkArray([1, 2, 3], 2).length !== 2) {
  throw new Error("db helpers failed");
}
if (BUNDLED_MIGRATIONS.length === 0 || splitSqlStatements("SELECT 1; SELECT 2;").length !== 2) {
  throw new Error("db migrations failed");
}

const t = createTranslator("en");
const path = buildLocalizedPath("/archive", "zh-CN", "en");
const html = renderHtmlDocument(
  <Column gap={2}>
    <Text>{theme.name} {t("nav.home")} {path}</Text>
  </Column>,
);
if (!html.includes("Verify")) throw new Error("JSX render failed");

const res = await app.request("/ping");
if ((await res.json() as { ok: boolean }).ok !== true) throw new Error("Router failed");

const _uiRefs: [
  typeof RinButton,
  RinDropdownMenuItem["id"],
  typeof copyToClipboard,
  typeof el,
  typeof hasPermission,
  typeof ServerPluginHost,
  typeof coreApi,
  typeof AdminBatchBar,
] = [RinButton, "item", copyToClipboard, el, hasPermission, ServerPluginHost, coreApi, AdminBatchBar];
void _uiRefs;

const mdEdge = await renderMarkdownEdgeFallback("# Hello\\n\\n\`\`\`ts\\nconst a = 1;\\n\`\`\`");
if (!mdEdge.renderedHtml.includes("rin-code")) throw new Error("Markdown edge failed");
const mdBrowser = await renderMarkdownBrowser("# Hello");
if (!mdBrowser.renderedHtml.includes("Hello")) throw new Error("Markdown browser failed");

console.log("Verified @openrin/* packed SDKs (types + runtime)");
`,
    );

    runOrThrow(
      ["bun", "x", "tsc", "--noEmit", "-p", join(consumerDir, "tsconfig.json")],
      consumerDir,
    );
    const runtimeOut = runOrThrow(["bun", join(consumerDir, "check.tsx")], consumerDir);
    console.log(runtimeOut.trim());
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function isAlreadyPublished(name: string, version: string): boolean {
  const proc = Bun.spawnSync(["npm", "view", `${name}@${version}`, "version"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return proc.exitCode === 0 && proc.stdout.toString().trim() === version;
}

async function publishAllSdks(args: string[]) {
  const dryRun = args.includes("--dry-run");
  const skipBuild = args.includes("--skip-build");
  const skipExisting = args.includes("--skip-existing");
  const provenance = args.includes("--provenance");
  const noCascade = args.includes("--no-cascade");
  const tagIdx = args.indexOf("--tag");
  const distTag = tagIdx !== -1 && args[tagIdx + 1] ? args[tagIdx + 1]! : "latest";
  const extraTagsIdx = args.indexOf("--extra-tags");
  const rawExtraTags = extraTagsIdx !== -1 && args[extraTagsIdx + 1] ? args[extraTagsIdx + 1]! : "";
  const extraTags = rawExtraTags
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => Boolean(tag) && tag !== distTag);

  if (!skipBuild) {
    await verifyAllSdks();
  }

  for (const dir of SDK_PACKAGE_DIRS) {
    const distDir = resolve(WORKSPACE_ROOT, "packages", dir, "dist");
    const pkg = JSON.parse(
      readFileSync(resolve(distDir, "package.json"), "utf8"),
    ) as PublishPackageJson;

    let publishedOrExists = false;
    let skippedExisting = false;
    if (skipExisting && isAlreadyPublished(pkg.name, pkg.version)) {
      console.log(`Skipping ${pkg.name}@${pkg.version} (already published)`);
      publishedOrExists = true;
      skippedExisting = true;
    } else {
      const cmd = ["npm", "publish", "--access", "public", "--tag", distTag];
      if (dryRun) cmd.push("--dry-run");
      if (provenance) cmd.push("--provenance");

      console.log(`Publishing ${pkg.name}@${pkg.version} (${cmd.join(" ")})...`);
      try {
        const out = runOrThrow(cmd, distDir);
        if (out.trim()) console.log(out.trim());
        publishedOrExists = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          skipExisting &&
          (msg.includes("previously published versions") ||
            msg.includes("previously staged version"))
        ) {
          console.log(`Skipping ${pkg.name}@${pkg.version} (already published on registry)`);
          publishedOrExists = true;
          skippedExisting = true;
        } else {
          throw err;
        }
      }
    }

    const currentDistTags = fetchPackageDistTags(pkg.name);
    const { tagsToAdd, skippedNewer } = computeDistTagUpdates({
      publishedVersion: pkg.version,
      primaryTag: distTag,
      alreadyPublished: skippedExisting,
      currentDistTags,
      explicitExtraTags: extraTags,
      cascade: !noCascade,
    });
    for (const item of skippedNewer) {
      console.log(`Keeping ${pkg.name}@${item.tag}=${item.current} (newer than ${pkg.version})`);
    }
    if (publishedOrExists && tagsToAdd.length > 0) {
      for (const tag of tagsToAdd) {
        const tagCmd = ["npm", "dist-tag", "add", `${pkg.name}@${pkg.version}`, tag];
        if (dryRun) {
          console.log(`[dry-run] ${tagCmd.join(" ")}`);
        } else {
          console.log(`Tagging ${pkg.name}@${pkg.version} as "${tag}"...`);
          const out = runOrThrow(tagCmd, distDir);
          if (out.trim()) console.log(out.trim());
        }
      }
    }
  }
}

function bumpAllVersions(nextVersion: string | undefined) {
  const clean = nextVersion?.trim().replace(/^v/, "") ?? "";
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(clean)) {
    throw new Error(`Invalid semver version: "${nextVersion ?? ""}"`);
  }
  const rootPkgPath = resolve(WORKSPACE_ROOT, "package.json");
  const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8")) as Record<string, unknown>;
  rootPkg.version = clean;
  writeFileSync(rootPkgPath, `${JSON.stringify(rootPkg, null, 2)}\n`);

  for (const dir of SDK_PACKAGE_DIRS) {
    const pkgPath = resolve(WORKSPACE_ROOT, "packages", dir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
    pkg.version = clean;
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

    const manifestPath = resolve(WORKSPACE_ROOT, "packages", dir, "rin.plugin.json");
    if (existsSync(manifestPath)) {
      const rawManifest = readFileSync(manifestPath, "utf8");
      if (/"version"\s*:\s*"[^"]*"/.test(rawManifest)) {
        writeFileSync(
          manifestPath,
          rawManifest.replace(/"version"\s*:\s*"[^"]*"/, `"version": ${JSON.stringify(clean)}`),
        );
      } else {
        const manifest = JSON.parse(rawManifest) as Record<string, unknown>;
        manifest.version = clean;
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      }
    }
  }
  console.log(
    `Updated lockstep version to ${clean} across root + ${SDK_PACKAGE_DIRS.length} packages.`,
  );
}

const [command = "build", ...rest] = process.argv.slice(2);

switch (command) {
  case "build":
    await buildAllSdks();
    break;
  case "pack":
    await buildAllSdks();
    packAllSdks(resolve(WORKSPACE_ROOT, "dist/sdk-tarballs"));
    break;
  case "verify":
    await verifyAllSdks();
    break;
  case "publish":
    await publishAllSdks(rest);
    break;
  case "version":
    bumpAllVersions(rest[0]);
    break;
  default:
    console.error(
      `Unknown sdk command: ${command}. Expected build | pack | verify | publish [--tag <tag>] [--extra-tags <csv>] [--no-cascade] [--dry-run] [--skip-build] [--skip-existing] [--provenance] | version <semver>`,
    );
    process.exit(1);
}
