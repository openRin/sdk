import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { WebAssetManifest } from "@openrin/web-host/asset-manifest";
import { build, type Manifest } from "vite";
import type { Unstable_RawConfig } from "wrangler";
import { rinCssImportGuardPlugin } from "../lib/css-guard.ts";
import {
  stripLegacyKatexFonts,
  stripMermaidElkLayout,
  withProductionNodeEnv,
} from "../lib/vite-prod.ts";

export function createAssetManifest(manifest: Manifest, rinDir: string): WebAssetManifest {
  function entry(key: string) {
    const chunk = manifest[key];
    if (!chunk) throw new Error(`Missing Vite manifest entry: ${key}`);
    return chunk;
  }

  const themeCss: Record<string, string> = {};
  const pluginCss: Record<string, string> = {};
  try {
    const pluginAssets = JSON.parse(
      readFileSync(resolve(rinDir, "generated/plugin-assets.json"), "utf8"),
    ) as {
      themes?: Record<string, string>;
      modules?: Record<string, string>;
    };
    for (const [id, relPath] of Object.entries(pluginAssets.themes ?? {})) {
      themeCss[id] = `/${entry(relPath).file}`;
    }
    for (const [id, relPath] of Object.entries(pluginAssets.modules ?? {})) {
      pluginCss[id] = `/${entry(relPath).file}`;
    }
  } catch {
    // No plugin assets configured.
  }

  function collectStaticPreloads(entryKey: string): string[] {
    const files = new Set<string>();
    function visit(key: string) {
      const chunk = entry(key);
      const url = `/${chunk.file}`;
      if (files.has(url)) return;
      files.add(url);
      chunk.imports?.forEach(visit);
    }
    visit(entryKey);
    return [...files];
  }

  const boot = entry("generated/islands-boot.ts");
  const enhancer = entry("generated/enhancer.ts");

  return {
    mode: "prod",
    baseCss: `/${entry("generated/main.less").file}`,
    themeCss,
    pluginCss,
    islandsEntry: `/${boot.file}`,
    enhancerEntry: `/${enhancer.file}`,
    islandsPreloads: collectStaticPreloads("generated/islands-boot.ts"),
    enhancerPreloads: collectStaticPreloads("generated/enhancer.ts"),
    islandPreloads: {},
  };
}

function resolveMigrationsDir(root: string): string {
  return existsSync(resolve(root, "migrations"))
    ? "../../../../migrations"
    : "../../../../node_modules/@openrin/db/migrations";
}

async function writeWranglerConfig(root: string, serverDistDir: string): Promise<void> {
  const rawText = await Bun.file(resolve(root, "wrangler.jsonc")).text();
  const { $schema: _schema, ...config } = Bun.JSONC.parse(rawText) as Unstable_RawConfig;
  const migrationsDir = resolveMigrationsDir(root);
  for (const db of config.d1_databases ?? []) {
    db.migrations_dir = migrationsDir;
  }
  const output = {
    ...config,
    main: "./index.js",
    no_bundle: true,
    rules: [{ type: "ESModule", globs: ["**/*.js"] }],
    assets: {
      directory: "../client",
      binding: "ASSETS",
      ...(config.assets?.run_worker_first !== undefined
        ? { run_worker_first: config.assets.run_worker_first }
        : {}),
    },
  };
  await Bun.write(resolve(serverDistDir, "wrangler.json"), JSON.stringify(output, null, 2));
}

const STATIC_ASSET_HEADERS = [
  "/assets/*",
  "  Cache-Control: public, max-age=31536000, immutable",
  "",
  "/fonts/*",
  "  Cache-Control: public, max-age=31536000, immutable",
  "",
].join("\n");

const ADMIN_ASSET_HEADERS = [
  "/admin/assets/*",
  "  Cache-Control: public, max-age=31536000, immutable",
  "",
  "/admin/",
  "  Cache-Control: no-cache, must-revalidate",
  "",
  "/admin/index.html",
  "  Cache-Control: no-cache, must-revalidate",
  "",
].join("\n");

export function formatClientHeaders(hasAdmin: boolean): string {
  return hasAdmin ? `${STATIC_ASSET_HEADERS}\n${ADMIN_ASSET_HEADERS}` : STATIC_ASSET_HEADERS;
}

export function injectAdminProsePreviewMeta(html: string, moduleUrl: string): string {
  if (!moduleUrl || html.includes('name="rin-prose-preview"')) return html;
  return html.replace(
    /<\/head>/i,
    `    <meta name="rin-prose-preview" content="${moduleUrl}" />\n  </head>`,
  );
}

const SHARED_RUNTIME_PACKAGES_RE =
  /(?:[\\/](?:packages|@openrin)[\\/](?:core|db|contracts|i18n|plugin-kernel|blog-core)(?:[\\/]|$)|[\\/](?:packages|@openrin)[\\/]server[\\/](?:src[\\/])?infra(?:[\\/]|$))/;
const EXCLUDED_SHARED_CHUNK_RE =
  /(?:[\\/](?:dictionaries|errors|migrations)[\\/]|[\\/]migrations(?:-manifest)?\.[tj]s$|[\\/]ai-provider\.[tj]s$|[\\/]node_modules[\\/]marked[\\/]|[\\/]plugins[\\/]importer[\\/]|[\\/]theme-classic[\\/])/;

export function isSharedRuntimeHelperModule(id: string): boolean {
  if (EXCLUDED_SHARED_CHUNK_RE.test(id)) return false;
  return SHARED_RUNTIME_PACKAGES_RE.test(id);
}

export async function buildWeb(root: string): Promise<void> {
  const rinDir = resolve(root, ".rin");
  const clientDistDir = resolve(rinDir, "dist/web/client");
  const serverDistDir = resolve(rinDir, "dist/web/server");
  const adminDistDir = resolve(rinDir, "dist/admin");

  const inputs: Record<string, string> = {
    main: resolve(rinDir, "generated/main.less"),
    enhancer: resolve(rinDir, "generated/enhancer.ts"),
    islandsBoot: resolve(rinDir, "generated/islands-boot.ts"),
  };
  const prosePreviewEntryPath = resolve(rinDir, "generated/prose-preview.ts");
  if (existsSync(prosePreviewEntryPath)) {
    inputs.prosePreview = prosePreviewEntryPath;
  }

  try {
    const pluginAssets = JSON.parse(
      readFileSync(resolve(rinDir, "generated/plugin-assets.json"), "utf8"),
    ) as { themes?: Record<string, string>; modules?: Record<string, string> };
    for (const [id, relPath] of Object.entries(pluginAssets.themes ?? {})) {
      inputs[`theme-${id}`] = resolve(rinDir, relPath);
    }
    for (const [id, relPath] of Object.entries(pluginAssets.modules ?? {})) {
      inputs[`plugin-${id}`] = resolve(rinDir, relPath);
    }
  } catch {
    // Ignore missing plugin-assets.json
  }

  await withProductionNodeEnv(() =>
    build({
      root: rinDir,
      mode: "production",
      configFile: false,
      logLevel: "warn",
      publicDir: false,
      define: {
        "process.env.NODE_ENV": '"production"',
      },
      oxc: {
        jsx: { development: false },
      },
      resolve: {
        dedupe: ["katex"],
      },
      plugins: [rinCssImportGuardPlugin(), stripLegacyKatexFonts(), stripMermaidElkLayout()],
      css: {
        preprocessorMaxWorkers: 0,
        preprocessorOptions: {
          less: { math: "parens-division" },
        },
      },
      build: {
        outDir: clientDistDir,
        emptyOutDir: true,
        manifest: true,
        // Lazy-loaded prose vendor grammars/parsers (Shiki cpp, mermaid parser)
        // exceed 500 kB while eager entry chunks stay tiny.
        chunkSizeWarningLimit: 1600,
        rollupOptions: {
          input: inputs,
          preserveEntrySignatures: "exports-only",
        },
      },
    }),
  );

  const manifestPath = resolve(clientDistDir, ".vite/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
  const prodManifest = createAssetManifest(manifest, rinDir);
  const prosePreviewChunk = manifest["generated/prose-preview.ts"];
  const prosePreviewUrl = prosePreviewChunk ? `/${prosePreviewChunk.file}` : "";

  const hasAdminDist = existsSync(adminDistDir);
  if (hasAdminDist) {
    const embeddedAdminDir = resolve(clientDistDir, "admin");
    rmSync(embeddedAdminDir, { recursive: true, force: true });
    mkdirSync(embeddedAdminDir, { recursive: true });
    cpSync(adminDistDir, embeddedAdminDir, { recursive: true });
    if (prosePreviewUrl) {
      const embeddedAdminHtmlPath = resolve(embeddedAdminDir, "index.html");
      if (existsSync(embeddedAdminHtmlPath)) {
        const rawHtml = readFileSync(embeddedAdminHtmlPath, "utf8");
        writeFileSync(
          embeddedAdminHtmlPath,
          injectAdminProsePreviewMeta(rawHtml, prosePreviewUrl),
          "utf8",
        );
      }
    }
  }
  writeFileSync(resolve(clientDistDir, "_headers"), formatClientHeaders(hasAdminDist), "utf8");

  await withProductionNodeEnv(() =>
    build({
      root: rinDir,
      mode: "production",
      configFile: false,
      logLevel: "warn",
      publicDir: false,
      define: {
        __RIN_ASSET_MANIFEST__: JSON.stringify(prodManifest),
        "process.env.NODE_ENV": '"production"',
      },
      oxc: {
        jsx: { development: false },
      },
      ssr: {
        target: "webworker",
        noExternal: true,
        resolve: { conditions: ["workerd", "worker", "browser", "module", "import"] },
      },
      build: {
        ssr: resolve(rinDir, "generated/worker-entry.ts"),
        outDir: serverDistDir,
        emptyOutDir: true,
        minify: true,
        target: "es2022",
        rollupOptions: {
          external: [/^cloudflare:/, /^node:/],
          output: {
            format: "es",
            codeSplitting: {
              groups: [
                {
                  name: "runtime-shared",
                  test: isSharedRuntimeHelperModule,
                  minShareCount: 2,
                  entriesAware: true,
                  entriesAwareMergeThreshold: 0,
                  priority: 10,
                },
              ],
            },
            entryFileNames: "index.js",
            chunkFileNames: "chunks/[name]-[hash].js",
          },
        },
      },
    }),
  );

  await writeWranglerConfig(root, serverDistDir);
}
