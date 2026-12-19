import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { RinPluginManifestSchema, v } from "@openrin/contracts";
import { loadRinAppConfig, type RinAppConfig } from "../config.ts";
import { assertNoBareUiStyleImport } from "./css-guard.ts";
import {
  collectCombinedPluginSpecs,
  readPackageVersion,
  resolveOptionalPluginFile,
  resolvePluginRoot,
  toImportSpecifier,
  toPosixRelative,
} from "./plugin-resolve.ts";
import {
  type PluginCodegenEntry,
  type ThemeCodegenEntry,
  writeGeneratedPluginFiles,
} from "./plugins-codegen.ts";

export { extractTarGz } from "./plugin-archive.ts";
export type { PluginSpec } from "./plugin-spec.ts";
export {
  parsePluginSpec,
  parsePluginsEnv,
  parsePluginsEnv as parsePluginSpecs,
} from "./plugin-spec.ts";

const BUILTIN_THEME_IDS = new Set<string>();

export interface SyncPluginsOptions {
  rawEnv?: string;
  builtinRawEnv?: string;
  forcedRawEnv?: string;
  workspaceRoot: string;
  appConfig?: RinAppConfig;
  githubToken?: string;
  fetchFn?: typeof fetch;
}

export async function syncPlugins(options: SyncPluginsOptions): Promise<{
  themes: string[];
  modules: string[];
  forcedModules: string[];
}> {
  const rinDir = resolve(options.workspaceRoot, ".rin");
  const generatedDir = resolve(rinDir, "generated");
  const generatedStylesDir = resolve(generatedDir, "styles");
  const pluginsWorkDir = resolve(options.workspaceRoot, ".rin-plugins");

  mkdirSync(generatedDir, { recursive: true });
  rmSync(generatedStylesDir, { recursive: true, force: true });
  rmSync(pluginsWorkDir, { recursive: true, force: true });

  const appConfig = options.appConfig ?? (await loadRinAppConfig(options.workspaceRoot));
  const { combinedSpecs, forcedModuleIds } = collectCombinedPluginSpecs({
    rawEnv: options.rawEnv,
    builtinRawEnv: options.builtinRawEnv,
    forcedRawEnv: options.forcedRawEnv,
    appConfig,
  });

  if (combinedSpecs.length === 0) {
    await writeGeneratedPluginFiles(options.workspaceRoot, [], [], [...forcedModuleIds], appConfig);
    return { themes: [], modules: [], forcedModules: [...forcedModuleIds] };
  }

  const resolvedRoots = await Promise.all(
    combinedSpecs.map(({ spec }, index) =>
      resolvePluginRoot({
        spec,
        index,
        workspaceRoot: options.workspaceRoot,
        pluginsWorkDir,
        pluginResolveFrom: appConfig.pluginResolveFrom,
        githubToken: options.githubToken,
        fetchFn: options.fetchFn,
      }),
    ),
  );

  const seenThemeIds = new Set<string>();
  const seenModuleIds = new Set<string>();
  const themeEntries: ThemeCodegenEntry[] = [];
  const pluginEntries: PluginCodegenEntry[] = [];

  for (let i = 0; i < combinedSpecs.length; i += 1) {
    const { spec, forced, community } = combinedSpecs[i]!;
    const pluginRoot = resolvedRoots[i]!;
    const manifestPath = resolve(pluginRoot, "rin.plugin.json");
    if (!existsSync(manifestPath)) {
      throw new Error(`Missing rin.plugin.json in plugin "${spec.raw}"`);
    }

    const rawManifest = await Bun.file(manifestPath).json();
    const parsed = v.safeParse(RinPluginManifestSchema, rawManifest);
    if (!parsed.success) {
      const issues = parsed.issues.map((issue) => issue.message).join("; ");
      throw new Error(`Invalid rin.plugin.json in "${spec.raw}": ${issues}`);
    }
    const pkgVersion = readPackageVersion(resolve(pluginRoot, "package.json"));
    const manifest = pkgVersion ? { ...parsed.output, version: pkgVersion } : parsed.output;

    if (manifest.kind === "theme") {
      if (BUILTIN_THEME_IDS.has(manifest.id) || seenThemeIds.has(manifest.id)) {
        throw new Error(`Duplicate or reserved theme id "${manifest.id}" in "${spec.raw}"`);
      }
      seenThemeIds.add(manifest.id);
    } else {
      if (seenModuleIds.has(manifest.id)) {
        if (!community) {
          throw new Error(`Duplicate plugin id "${manifest.id}" in "${spec.raw}"`);
        }
        console.warn(
          `[openrin] Skipping community plugin "${spec.raw}" because built-in plugin "${manifest.id}" already provides this ID.`,
        );
        continue;
      }
      seenModuleIds.add(manifest.id);
    }

    let styleRel: string | undefined;
    if (manifest.styles) {
      const styleFile = resolveOptionalPluginFile(
        pluginRoot,
        manifest.styles,
        "styles",
        manifest.id,
      )!;
      if (styleFile.endsWith(".less") || styleFile.endsWith(".css")) {
        assertNoBareUiStyleImport(await Bun.file(styleFile).text(), styleFile);
      }
      mkdirSync(generatedStylesDir, { recursive: true });
      const ext = styleFile.endsWith(".css") ? ".css" : ".less";
      const prefix = manifest.kind === "theme" ? "theme" : "plugin";
      const wrapperFile = resolve(generatedStylesDir, `${prefix}-${manifest.id}${ext}`);
      const importPath = toImportSpecifier(generatedStylesDir, styleFile);
      await Bun.write(wrapperFile, `@import ${JSON.stringify(importPath)};\n`);
      styleRel = toPosixRelative(rinDir, wrapperFile);
    }

    if (manifest.kind === "theme") {
      const entryFile = resolveOptionalPluginFile(pluginRoot, manifest.entry, "entry", manifest.id);
      if (!entryFile) {
        throw new Error(`Theme "${manifest.id}" must declare "entry" in rin.plugin.json`);
      }
      const explicitMetaFile = resolveOptionalPluginFile(
        pluginRoot,
        manifest.meta,
        "meta",
        manifest.id,
      );
      const metaFile = explicitMetaFile ?? entryFile;
      const pkgBase = spec.kind === "npm" ? spec.packageName : undefined;
      themeEntries.push({
        manifest,
        entryImport: pkgBase ?? toImportSpecifier(generatedDir, entryFile),
        metaImport: pkgBase
          ? explicitMetaFile
            ? `${pkgBase}/meta`
            : pkgBase
          : toImportSpecifier(generatedDir, metaFile),
        styleRel,
      });
    } else {
      if (forced) forcedModuleIds.add(manifest.id);

      const serverFile = resolveOptionalPluginFile(
        pluginRoot,
        manifest.server,
        "server",
        manifest.id,
      );
      const ssrFile = resolveOptionalPluginFile(pluginRoot, manifest.ssr, "ssr", manifest.id);
      const adminFile = resolveOptionalPluginFile(pluginRoot, manifest.admin, "admin", manifest.id);
      const configSchemaFile = resolveOptionalPluginFile(
        pluginRoot,
        manifest.configSchema,
        "configSchema",
        manifest.id,
      );
      const migrationsFile = resolveOptionalPluginFile(
        pluginRoot,
        manifest.migrations,
        "migrations",
        manifest.id,
      );

      if (!serverFile && !ssrFile && !adminFile) {
        throw new Error(
          `Plugin "${manifest.id}" must declare at least one of "server", "ssr", or "admin"`,
        );
      }

      const islandImports: PluginCodegenEntry["islandImports"] = [];
      for (const [islandName, relPath] of Object.entries(manifest.islands ?? {})) {
        const islandFile = resolveOptionalPluginFile(
          pluginRoot,
          relPath,
          `islands.${islandName}`,
          manifest.id,
        )!;
        islandImports.push({
          name: islandName,
          clientImport: toImportSpecifier(generatedDir, islandFile),
          webRel: toPosixRelative(rinDir, islandFile),
        });
      }

      const pkgBase = spec.kind === "npm" ? spec.packageName : undefined;
      pluginEntries.push({
        manifest,
        serverImport: serverFile
          ? pkgBase
            ? `${pkgBase}/server`
            : toImportSpecifier(generatedDir, serverFile)
          : undefined,
        ssrImport: ssrFile
          ? pkgBase
            ? `${pkgBase}/ssr`
            : toImportSpecifier(generatedDir, ssrFile)
          : undefined,
        adminImport: adminFile
          ? pkgBase
            ? `${pkgBase}/admin`
            : toImportSpecifier(generatedDir, adminFile)
          : undefined,
        configSchemaImport: configSchemaFile
          ? pkgBase
            ? `${pkgBase}/config-schema`
            : toImportSpecifier(generatedDir, configSchemaFile)
          : undefined,
        migrationsImport: migrationsFile
          ? pkgBase
            ? `${pkgBase}/migrations`
            : toImportSpecifier(generatedDir, migrationsFile)
          : undefined,
        islandImports,
        styleRel,
        forced,
        community,
      });
    }
  }

  await writeGeneratedPluginFiles(
    options.workspaceRoot,
    themeEntries,
    pluginEntries,
    [...forcedModuleIds],
    appConfig,
  );
  return {
    themes: themeEntries.map((t) => t.manifest.id),
    modules: pluginEntries.map((p) => p.manifest.id),
    forcedModules: [...forcedModuleIds],
  };
}
