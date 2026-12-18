import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { WebAssetManifest } from "@openrin/web-host/asset-manifest";
import { build, type Manifest } from "vite";
import type { Unstable_RawConfig } from "wrangler";
import { stripLegacyKatexFonts, withProductionNodeEnv } from "../lib/vite-prod.ts";

function createAssetManifest(manifest: Manifest, rinDir: string): WebAssetManifest {
  function entry(key: string) {
    const chunk = manifest[key];
    if (!chunk) throw new Error(`Missing Vite manifest entry: ${key}`);
    return chunk;
  }

  const islandEntries: Record<string, string> = {};
  const themeCss: Record<string, string> = {};
  const pluginCss: Record<string, string> = {};
  try {
    const pluginAssets = JSON.parse(
      readFileSync(resolve(rinDir, "generated/plugin-assets.json"), "utf8"),
    ) as {
      themes?: Record<string, string>;
      modules?: Record<string, string>;
      islands?: Record<string, string>;
    };
    for (const [id, relPath] of Object.entries(pluginAssets.themes ?? {})) {
      themeCss[id] = `/${entry(relPath).file}`;
    }
    for (const [id, relPath] of Object.entries(pluginAssets.modules ?? {})) {
      pluginCss[id] = `/${entry(relPath).file}`;
    }
    for (const [name, relPath] of Object.entries(pluginAssets.islands ?? {})) {
      islandEntries[name] = relPath;
    }
  } catch {
    // No plugin assets configured.
  }

  const boot = entry("generated/islands-boot.ts");
  function preloads(name: string) {
    const files = new Set<string>();
    function visit(key: string) {
      const chunk = entry(key);
      const url = `/${chunk.file}`;
      if (files.has(url)) return;
      files.add(url);
      chunk.imports?.forEach(visit);
    }
    const islandKey = islandEntries[name];
    if (islandKey) visit(islandKey);
    boot.imports?.forEach(visit);
    return [...files];
  }

  const islandPreloads: Record<string, string[]> = {};
  for (const name of Object.keys(islandEntries)) {
    islandPreloads[name] = preloads(name);
  }

  return {
    mode: "prod",
    baseCss: `/${entry("generated/main.less").file}`,
    themeCss,
    pluginCss,
    islandsEntry: `/${boot.file}`,
    enhancerEntry: `/${entry("generated/enhancer.ts").file}`,
    islandPreloads,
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
      plugins: [stripLegacyKatexFonts()],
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
        rollupOptions: { input: inputs },
      },
    }),
  );

  const manifestPath = resolve(clientDistDir, ".vite/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
  const prodManifest = createAssetManifest(manifest, rinDir);

  if (existsSync(adminDistDir)) {
    const embeddedAdminDir = resolve(clientDistDir, "admin");
    rmSync(embeddedAdminDir, { recursive: true, force: true });
    mkdirSync(embeddedAdminDir, { recursive: true });
    cpSync(adminDistDir, embeddedAdminDir, { recursive: true });
    writeFileSync(
      resolve(clientDistDir, "_headers"),
      "/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/fonts/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/admin/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/admin/*\n  Cache-Control: no-cache, must-revalidate\n",
      "utf8",
    );
  }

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
            codeSplitting: true,
            entryFileNames: "index.js",
            chunkFileNames: "chunks/[name]-[hash].js",
          },
        },
      },
    }),
  );

  await writeWranglerConfig(root, serverDistDir);
}
