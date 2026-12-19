import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { extractInlineRegistrations } from "./i18n-check-inline.ts";
import {
  addEntryToLayer,
  createEmptyLayer,
  loadDictionaryDirLayer,
  loadLocaleMapFileLayer,
} from "./i18n-check-layers.ts";
import { tokenizeTs } from "./i18n-check-lexer.ts";
import type {
  DictionaryKind,
  DictionaryLayer,
  DuplicatePropertyIssue,
  ResolvedI18nCheckConfig,
} from "./i18n-check-types.ts";

function firstExisting(root: string, candidates: readonly string[]): string | null {
  for (const rel of candidates) {
    const full = join(root, rel);
    if (existsSync(full)) return full;
  }
  return null;
}

function loadExternalPluginMessages(
  root: string,
  locales: readonly string[],
  layers: DictionaryLayer[],
): void {
  const scopeDir = join(root, "node_modules/@openrin");
  if (!existsSync(scopeDir) || !statSync(scopeDir).isDirectory()) return;
  const realRoot = realpathSync(root);
  const realNodeModulesPrefix = `${join(realRoot, "node_modules")}${sep}`;
  const localeSet = new Set(locales);

  for (const pkg of readdirSync(scopeDir).sort()) {
    if (!pkg.startsWith("plugin-")) continue;
    const adminFile = firstExisting(join(scopeDir, pkg), [
      "admin.js",
      "dist/admin.js",
      "src/admin.ts",
    ]);
    if (!adminFile) continue;
    const realAdmin = realpathSync(adminFile);
    if (realAdmin.startsWith(`${realRoot}${sep}`) && !realAdmin.startsWith(realNodeModulesPrefix)) {
      continue;
    }
    const extracted = extractInlineRegistrations(
      tokenizeTs(readFileSync(adminFile, "utf-8")),
      adminFile,
      localeSet,
    );
    if (extracted.ui.size === 0) continue;
    const layer = createEmptyLayer(`@openrin/${pkg}`, "ui", false);
    for (const [loc, flat] of extracted.ui) {
      for (const [key, entry] of flat) {
        addEntryToLayer(layer, loc, key, {
          file: adminFile,
          line: entry.line,
          value: entry.value,
          layer: layer.name,
        });
      }
    }
    layers.push(layer);
  }
}

export function discoverStaticLayers(
  root: string,
  config: ResolvedI18nCheckConfig,
  duplicates: DuplicatePropertyIssue[],
  dictionaryFiles: Set<string>,
): DictionaryLayer[] {
  const layers: DictionaryLayer[] = [];
  const addedPaths = new Set<string>();

  const push = (
    loader: typeof loadDictionaryDirLayer,
    path: string | null,
    name: string,
    kind: DictionaryKind,
    owned: boolean,
  ) => {
    if (!path) return;
    const abs = resolve(path);
    if (addedPaths.has(abs)) return;
    const layer = loader(abs, name, kind, owned, config.locales, duplicates, dictionaryFiles);
    if (layer) {
      addedPaths.add(abs);
      layers.push(layer);
    }
  };

  if (config.mode === "sdk") {
    push(
      loadDictionaryDirLayer,
      join(root, "packages/i18n/src/dictionaries"),
      "@openrin/i18n",
      "ui",
      true,
    );
    push(
      loadDictionaryDirLayer,
      join(root, "packages/i18n/src/errors"),
      "@openrin/i18n/errors",
      "server-error",
      true,
    );
    push(
      loadLocaleMapFileLayer,
      join(root, "packages/admin-runtime/src/lib/i18n-ext.ts"),
      "@openrin/admin-runtime/i18n-ext",
      "ui",
      true,
    );
    const packagesDir = join(root, "packages");
    if (existsSync(packagesDir) && statSync(packagesDir).isDirectory()) {
      for (const entry of readdirSync(packagesDir).sort()) {
        if (entry === "i18n") continue;
        const sub = join(packagesDir, entry);
        if (!statSync(sub).isDirectory()) continue;
        push(
          loadDictionaryDirLayer,
          join(sub, "src/i18n/dictionaries"),
          `packages/${entry}`,
          "ui",
          true,
        );
      }
    }
  } else {
    push(
      loadDictionaryDirLayer,
      firstExisting(root, [
        "node_modules/@openrin/i18n/dictionaries",
        "node_modules/@openrin/i18n/src/dictionaries",
        "node_modules/@openrin/i18n/dist/dictionaries",
      ]),
      "@openrin/i18n",
      "ui",
      false,
    );
    push(
      loadDictionaryDirLayer,
      firstExisting(root, [
        "node_modules/@openrin/i18n/errors",
        "node_modules/@openrin/i18n/src/errors",
        "node_modules/@openrin/i18n/dist/errors",
      ]),
      "@openrin/i18n/errors",
      "server-error",
      false,
    );
    const extDictDir = firstExisting(root, [
      "node_modules/@openrin/admin-runtime/i18n/dictionaries",
      "node_modules/@openrin/admin-runtime/src/i18n/dictionaries",
      "node_modules/@openrin/admin-runtime/dist/i18n/dictionaries",
    ]);
    if (extDictDir) {
      push(loadDictionaryDirLayer, extDictDir, "@openrin/admin-runtime/i18n-ext", "ui", false);
    } else {
      push(
        loadLocaleMapFileLayer,
        firstExisting(root, [
          "node_modules/@openrin/admin-runtime/lib/i18n-ext.js",
          "node_modules/@openrin/admin-runtime/src/lib/i18n-ext.ts",
          "node_modules/@openrin/admin-runtime/dist/lib/i18n-ext.js",
        ]),
        "@openrin/admin-runtime/i18n-ext",
        "ui",
        false,
      );
    }
    loadExternalPluginMessages(root, config.locales, layers);

    for (const base of ["packages", "plugins"]) {
      const baseDir = join(root, base);
      if (!existsSync(baseDir) || !statSync(baseDir).isDirectory()) continue;
      for (const entry of readdirSync(baseDir).sort()) {
        const sub = join(baseDir, entry);
        if (!statSync(sub).isDirectory()) continue;
        push(
          loadDictionaryDirLayer,
          join(sub, "src/i18n/dictionaries"),
          `${base}/${entry}`,
          "ui",
          true,
        );
        push(
          loadDictionaryDirLayer,
          join(sub, "src/i18n/errors"),
          `${base}/${entry}/errors`,
          "server-error",
          true,
        );
      }
    }
    push(loadDictionaryDirLayer, join(root, "src/i18n/dictionaries"), "src/i18n", "ui", true);
    push(
      loadDictionaryDirLayer,
      join(root, "src/i18n/errors"),
      "src/i18n/errors",
      "server-error",
      true,
    );
  }

  for (const extraRel of config.extraDictionaryPaths) {
    const abs = resolve(root, extraRel);
    if (!existsSync(abs)) continue;
    const kind: DictionaryKind = basename(abs).toLowerCase().includes("error")
      ? "server-error"
      : "ui";
    const layerName = relative(root, abs) || extraRel;
    push(
      statSync(abs).isDirectory() ? loadDictionaryDirLayer : loadLocaleMapFileLayer,
      abs,
      layerName,
      kind,
      true,
    );
  }

  return layers;
}
