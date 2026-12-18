import { existsSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import vue from "@vitejs/plugin-vue";
import { build, type Plugin } from "vite";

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

  await build({
    root: resolve(rinDir, "generated"),
    base: "/admin/",
    configFile: false,
    logLevel: "warn",
    plugins: [vue(), cfasyncOptOut()],
    css: {
      preprocessorMaxWorkers: 0,
      preprocessorOptions: {
        less: { math: "parens-division" },
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: inputHtml,
      },
    },
  });

  const emittedHtml = resolve(outDir, "admin-index.html");
  const targetHtml = resolve(outDir, "index.html");
  if (existsSync(emittedHtml) && !existsSync(targetHtml)) {
    renameSync(emittedHtml, targetHtml);
  }
}
