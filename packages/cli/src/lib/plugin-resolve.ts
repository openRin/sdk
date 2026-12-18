import { cpSync, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { PLUGIN_ID_REGEX } from "@openrin/contracts";
import type { RinAppConfig } from "../config.ts";
import { downloadGitHubArchive } from "./plugin-archive.ts";
import { type PluginSpec, parsePluginSpec, parsePluginsEnv } from "./plugin-spec.ts";

export interface CombinedPluginSpec {
  spec: PluginSpec;
  forced: boolean;
  community: boolean;
}

export function toImportSpecifier(fromDir: string, targetFile: string): string {
  const rel = relative(fromDir, targetFile).replaceAll("\\", "/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

export function toPosixRelative(fromDir: string, targetFile: string): string {
  return relative(fromDir, targetFile).replaceAll("\\", "/");
}

export function resolveOptionalPluginFile(
  pluginRoot: string,
  relPath: string | undefined,
  fieldLabel: string,
  pluginId: string,
): string | undefined {
  if (!relPath) return undefined;
  const resolved = resolve(pluginRoot, relPath);
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    throw new Error(`Missing ${fieldLabel} file "${relPath}" in plugin "${pluginId}"`);
  }
  return resolved;
}

export function tokenizePluginInput(rawEnv: string): string[] {
  return rawEnv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .flatMap((line) => line.split(/[,;\s]+/))
    .map((item) => item.trim())
    .filter(Boolean);
}

function resolveNpmPluginRoot(workspaceRoot: string, packageName: string): string {
  const req = createRequire(resolve(workspaceRoot, "package.json"));
  try {
    return dirname(req.resolve(`${packageName}/rin-plugin.json`));
  } catch {
    const fallback = resolve(workspaceRoot, "node_modules", packageName);
    if (existsSync(resolve(fallback, "rin-plugin.json"))) {
      return fallback;
    }
    throw new Error(`NPM plugin "${packageName}" not found or missing rin-plugin.json`);
  }
}

export function collectCombinedPluginSpecs(options: {
  rawEnv?: string;
  builtinRawEnv?: string;
  forcedRawEnv?: string;
  appConfig: RinAppConfig;
}): { combinedSpecs: CombinedPluginSpec[]; forcedModuleIds: Set<string> } {
  const builtinSpecs: CombinedPluginSpec[] = [];

  if (options.builtinRawEnv !== undefined) {
    for (const token of tokenizePluginInput(options.builtinRawEnv)) {
      if (PLUGIN_ID_REGEX.test(token)) {
        builtinSpecs.push({
          spec: { kind: "workspace", raw: token, path: `plugins/${token}` },
          forced: false,
          community: false,
        });
      } else {
        builtinSpecs.push({ spec: parsePluginSpec(token), forced: false, community: false });
      }
    }
  } else {
    for (const token of options.appConfig.plugins ?? []) {
      const spec = PLUGIN_ID_REGEX.test(token)
        ? ({ kind: "workspace", raw: token, path: `plugins/${token}` } satisfies PluginSpec)
        : parsePluginSpec(token);
      builtinSpecs.push({ spec, forced: false, community: false });
    }
  }

  const builtinRaws = new Set(builtinSpecs.map((item) => item.spec.raw));
  const baseSpecs = parsePluginsEnv(options.rawEnv)
    .filter((spec) => !builtinRaws.has(spec.raw))
    .map((spec) => ({ spec, forced: false, community: true }));

  const forcedModuleIds = new Set<string>(options.appConfig.lockedPlugins ?? []);
  const combinedSpecs = [...builtinSpecs, ...baseSpecs];
  const seenRawSpecs = new Set(combinedSpecs.map((item) => item.spec.raw));

  for (const token of tokenizePluginInput(options.forcedRawEnv ?? "")) {
    if (PLUGIN_ID_REGEX.test(token)) {
      forcedModuleIds.add(token);
      continue;
    }
    const spec = parsePluginSpec(token);
    const existing = combinedSpecs.find((item) => item.spec.raw === spec.raw);
    if (existing) {
      existing.forced = true;
    } else if (!seenRawSpecs.has(spec.raw)) {
      seenRawSpecs.add(spec.raw);
      combinedSpecs.push({ spec, forced: true, community: true });
    }
  }

  return { combinedSpecs, forcedModuleIds };
}

export async function resolvePluginRoot(options: {
  spec: PluginSpec;
  index: number;
  workspaceRoot: string;
  pluginsWorkDir: string;
  githubToken?: string;
  fetchFn?: typeof fetch;
}): Promise<string> {
  const { spec, index, workspaceRoot, pluginsWorkDir } = options;
  if (spec.kind === "npm") {
    return resolveNpmPluginRoot(workspaceRoot, spec.packageName);
  }
  if (spec.kind === "workspace") {
    const srcDir = resolve(workspaceRoot, spec.path);
    if (!existsSync(srcDir)) {
      throw new Error(`Workspace plugin directory not found: "${spec.path}"`);
    }
    return srcDir;
  }
  const destRoot = resolve(pluginsWorkDir, `plugin-${index}`);
  if (spec.kind === "local") {
    const srcDir = resolve(workspaceRoot, spec.path);
    if (!existsSync(srcDir)) {
      throw new Error(`Local plugin directory not found: "${spec.path}"`);
    }
    cpSync(srcDir, destRoot, {
      recursive: true,
      filter: (src) => {
        const rel = relative(srcDir, src);
        return !rel || !/(?:^|[\\/])(?:node_modules|\.git|dist)(?:[\\/]|$)/.test(rel);
      },
    });
    return destRoot;
  }
  await downloadGitHubArchive({
    owner: spec.owner,
    repo: spec.repo,
    ref: spec.ref,
    rawSpec: spec.raw,
    destDir: destRoot,
    githubToken: options.githubToken,
    fetchFn: options.fetchFn,
  });
  return spec.subpath ? resolve(destRoot, spec.subpath) : destRoot;
}
