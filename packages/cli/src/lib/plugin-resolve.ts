import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type BuildInfoDTO, PLUGIN_ID_REGEX } from "@openrin/contracts";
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

function tryResolvePluginManifestFrom(anchorPkgJson: string, packageName: string): string | null {
  try {
    const req = createRequire(anchorPkgJson);
    return dirname(req.resolve(`${packageName}/rin.plugin.json`));
  } catch {
    const fallback = resolve(dirname(anchorPkgJson), "node_modules", packageName);
    if (existsSync(resolve(fallback, "rin.plugin.json"))) {
      return fallback;
    }
    return null;
  }
}

function resolveAnchorPackageJson(workspaceRoot: string, anchor: string): string | null {
  if (anchor.startsWith(".") || anchor.startsWith("/")) {
    const full = resolve(workspaceRoot, anchor);
    return full.endsWith(".json") ? full : resolve(full, "package.json");
  }
  try {
    const rootReq = createRequire(resolve(workspaceRoot, "package.json"));
    return rootReq.resolve(`${anchor}/package.json`);
  } catch {
    const fallback = resolve(workspaceRoot, "node_modules", anchor, "package.json");
    return existsSync(fallback) ? fallback : null;
  }
}

export function resolveNpmPluginRoot(
  workspaceRoot: string,
  packageName: string,
  pluginResolveFrom?: string,
): string {
  const rootAnchor = resolve(workspaceRoot, "package.json");
  const fromRoot = tryResolvePluginManifestFrom(rootAnchor, packageName);
  if (fromRoot) return fromRoot;

  const secondaryAnchors = [pluginResolveFrom, "@openrin/preset-blog"].filter(
    (item, idx, list): item is string => Boolean(item) && list.indexOf(item) === idx,
  );
  for (const anchor of secondaryAnchors) {
    const anchorPkgJson = resolveAnchorPackageJson(workspaceRoot, anchor);
    if (!anchorPkgJson) continue;
    const resolved = tryResolvePluginManifestFrom(anchorPkgJson, packageName);
    if (resolved) return resolved;
  }

  throw new Error(`NPM plugin "${packageName}" not found or missing rin.plugin.json`);
}

export function readPackageVersion(pkgJsonPath: string): string | null {
  try {
    if (!existsSync(pkgJsonPath)) return null;
    const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : null;
  } catch {
    return null;
  }
}

function readCliPackageVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const rel of ["../package.json", "../../package.json"]) {
    const candidate = resolve(here, rel);
    try {
      if (!existsSync(candidate)) continue;
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as {
        name?: unknown;
        version?: unknown;
      };
      if (
        parsed.name === "@openrin/cli" &&
        typeof parsed.version === "string" &&
        parsed.version.trim()
      ) {
        return parsed.version.trim();
      }
    } catch {
      // ignore invalid package.json
    }
  }
  return "0.0.0";
}

const COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;

export function normalizeShortCommitSha(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!COMMIT_SHA_REGEX.test(trimmed)) return null;
  return trimmed.slice(0, 7).toLowerCase();
}

export function readPackageCommitSha(pkgJsonPath: string): string | null {
  try {
    if (!existsSync(pkgJsonPath)) return null;
    const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { rinCommitSha?: unknown };
    return normalizeShortCommitSha(parsed.rinCommitSha);
  } catch {
    return null;
  }
}

export function resolveGitShortSha(cwd: string): string | null {
  try {
    const result = spawnSync("git", ["rev-parse", "--short=7", "HEAD"], {
      cwd,
      encoding: "utf8",
      timeout: 2000,
    });
    if (result.status !== 0) return null;
    return normalizeShortCommitSha(result.stdout);
  } catch {
    return null;
  }
}

export function resolveBuildCommitSha(
  workspaceRoot: string,
  presetPkgJson: string | null,
): string | null {
  const explicitSha = normalizeShortCommitSha(process.env.RIN_COMMIT_SHA);
  if (explicitSha) return explicitSha;

  const presetSha = presetPkgJson ? readPackageCommitSha(presetPkgJson) : null;
  if (presetSha) return presetSha;

  const isExternalPreset = Boolean(presetPkgJson?.replaceAll("\\", "/").includes("/node_modules/"));
  if (isExternalPreset) return null;

  for (const candidate of [
    process.env.GITHUB_SHA,
    process.env.CF_PAGES_COMMIT_SHA,
    process.env.WORKERS_CI_COMMIT_SHA,
  ]) {
    const envSha = normalizeShortCommitSha(candidate);
    if (envSha) return envSha;
  }

  return resolveGitShortSha(workspaceRoot);
}

export function resolveBuildInfo(workspaceRoot: string): BuildInfoDTO {
  const sdkVersion = readCliPackageVersion();
  const presetPkgJson = resolveAnchorPackageJson(workspaceRoot, "@openrin/preset-blog");
  const presetVersion = presetPkgJson ? readPackageVersion(presetPkgJson) : null;
  const rootVersion = readPackageVersion(resolve(workspaceRoot, "package.json"));
  const appVersion = presetVersion ?? rootVersion ?? sdkVersion;
  const releasePackage = presetVersion ? "@openrin/preset-blog" : "@openrin/cli";
  const releaseChannel = process.env.RIN_VERSION?.trim() || null;
  const commitSha = resolveBuildCommitSha(workspaceRoot, presetPkgJson);
  return {
    sdkVersion,
    appVersion,
    releasePackage,
    releaseChannel,
    ...(commitSha ? { commitSha } : {}),
    builtAt: new Date().toISOString(),
  };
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
  pluginResolveFrom?: string;
  githubToken?: string;
  fetchFn?: typeof fetch;
}): Promise<string> {
  const { spec, index, workspaceRoot, pluginsWorkDir } = options;
  if (spec.kind === "npm") {
    return resolveNpmPluginRoot(workspaceRoot, spec.packageName, options.pluginResolveFrom);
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
