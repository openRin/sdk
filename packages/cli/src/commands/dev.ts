import { spawn } from "node:child_process";
import { resolve } from "node:path";
import vue from "@vitejs/plugin-vue";
import { createServer } from "vite";
import { loadRinAppConfig } from "../config.ts";
import { buildApp, syncAppPlugins } from "./build.ts";

export async function devApp(root = process.cwd(), opts: { admin?: boolean } = {}): Promise<void> {
  const config = await loadRinAppConfig(root);

  if (opts.admin) {
    await syncAppPlugins(root);
    const port = config.adminDevPort ?? 4322;
    const workerPort = config.devPort ?? 4321;
    const server = await createServer({
      root: resolve(root, ".rin/generated"),
      base: "/admin/",
      configFile: false,
      plugins: [vue()],
      css: {
        preprocessorMaxWorkers: 0,
        preprocessorOptions: { less: { math: "parens-division" } },
      },
      server: {
        port,
        proxy: {
          "/api": { target: `http://localhost:${workerPort}`, changeOrigin: true },
        },
      },
    });
    await server.listen();
    server.printUrls();
    return;
  }

  await buildApp(root);
  const port = config.devPort ?? 4321;
  const child = spawn(
    "bun",
    [
      "x",
      "wrangler",
      "dev",
      "--config",
      ".rin/dist/web/server/wrangler.json",
      "--persist-to",
      ".rin/.wrangler/state",
      "--port",
      String(port),
    ],
    { cwd: root, stdio: "inherit" },
  );

  await new Promise<void>((resolvePromise, reject) => {
    child.on("exit", (code) => {
      if (code === 0 || code === null) resolvePromise();
      else reject(new Error(`wrangler dev exited with code ${code}`));
    });
    child.on("error", reject);
  });
}
