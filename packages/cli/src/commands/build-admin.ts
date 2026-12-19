import { existsSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import vue from "@vitejs/plugin-vue";
import { build, type Plugin } from "vite";
import { rinCssImportGuardPlugin } from "../lib/css-guard.ts";
import { stripLegacyKatexFonts, withProductionNodeEnv } from "../lib/vite-prod.ts";

function cfasyncOptOut(): Plugin {
  return {
    name: "cfasync-opt-out",
    transformIndexHtml(html) {
      return html.replace(/<script(?![^>]*data-cfasync)/g, '<script data-cfasync="false"');
    },
  };
}

export async function buildAdmin(root: string): Promise<void> {
  const rinDir = resolve(root, ".rin");
  const outDir = resolve(rinDir, "dist/admin");
  const inputHtml = resolve(rinDir, "generated/admin-index.html");

  await withProductionNodeEnv(() =>
    build({
      root: resolve(rinDir, "generated"),
      base: "/admin/",
      mode: "production",
      configFile: false,
      logLevel: "warn",
      define: {
        "process.env.NODE_ENV": '"production"',
        __VUE_PROD_DEVTOOLS__: "false",
      },
      oxc: {
        jsx: { development: false },
      },
      resolve: {
        dedupe: ["katex"],
      },
      plugins: [
        rinCssImportGuardPlugin(),
        stripLegacyKatexFonts(),
        vue({ isProduction: true }),
        cfasyncOptOut(),
      ],
      css: {
        preprocessorMaxWorkers: 0,
        preprocessorOptions: {
          less: { math: "parens-division" },
        },
      },
      build: {
        outDir,
        emptyOutDir: true,
        chunkSizeWarningLimit: 1600,
        rollupOptions: {
          input: inputHtml,
        },
      },
    }),
  );

  const emittedHtml = resolve(outDir, "admin-index.html");
  const targetHtml = resolve(outDir, "index.html");
  if (existsSync(emittedHtml) && !existsSync(targetHtml)) {
    renameSync(emittedHtml, targetHtml);
  }
}
