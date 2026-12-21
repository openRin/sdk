import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { loadRinAppConfig } from "../config.ts";
import { syncPlugins } from "../lib/plugins.ts";
import { buildAdmin } from "./build-admin.ts";
import { buildWeb } from "./build-web.ts";

export async function syncAppPlugins(root = process.cwd()) {
  const appConfig = await loadRinAppConfig(root);
  const res = await syncPlugins({
    workspaceRoot: root,
    appConfig,
    rawEnv: process.env.RIN_PLUGINS ?? "",
    builtinRawEnv:
      "RIN_BUILTIN_PLUGINS" in process.env ? process.env.RIN_BUILTIN_PLUGINS : undefined,
    forcedRawEnv: process.env.RIN_FORCE_PLUGINS ?? "",
    githubToken: process.env.GITHUB_TOKEN,
  });
  console.log(
    `[openrin] Synced ${res.themes.length} theme(s) [${res.themes.join(", ") || "none"}], ${res.modules.length} plugin(s) [${res.modules.join(", ") || "none"}]`,
  );
  return res;
}

export async function buildApp(root = process.cwd()): Promise<void> {
  await syncAppPlugins(root);
  const hasAdmin = existsSync(resolve(root, ".rin/generated/admin-entry.ts"));
  if (hasAdmin) {
    console.log("[openrin] Building Admin SPA...");
    await buildAdmin(root);
  } else {
    rmSync(resolve(root, ".rin/dist/admin"), { recursive: true, force: true });
    console.log("[openrin] Skipping Admin SPA build (no admin plugins).");
  }
  console.log("[openrin] Building Web Worker + client assets...");
  await buildWeb(root);
}
