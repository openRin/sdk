import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tokenizeTs } from "./i18n-check-lexer.ts";
import {
  extractLocaleMapFromNode,
  extractNamedObjects,
  flattenObjectNode,
} from "./i18n-check-parser.ts";
import type {
  DictionaryKind,
  DictionaryLayer,
  DuplicatePropertyIssue,
  KeyLocation,
} from "./i18n-check-types.ts";

export function createEmptyLayer(
  name: string,
  kind: DictionaryKind,
  owned: boolean,
): DictionaryLayer {
  return { name, kind, owned, locales: new Map(), occurrences: new Map() };
}

export function addEntryToLayer(
  layer: DictionaryLayer,
  locale: string,
  key: string,
  loc: KeyLocation,
): void {
  let localeMap = layer.locales.get(locale);
  if (!localeMap) {
    localeMap = new Map();
    layer.locales.set(locale, localeMap);
  }
  if (!localeMap.has(key)) localeMap.set(key, loc);

  let occMap = layer.occurrences.get(locale);
  if (!occMap) {
    occMap = new Map();
    layer.occurrences.set(locale, occMap);
  }
  let list = occMap.get(key);
  if (!list) {
    list = [];
    occMap.set(key, list);
  }
  list.push(loc);
}

function isDictCodeFile(name: string): boolean {
  if (name.endsWith(".d.ts") || name.endsWith(".test.ts") || name.endsWith(".spec.ts")) {
    return false;
  }
  return name.endsWith(".ts") || name.endsWith(".js");
}

function loadSingleLocaleFile(
  filePath: string,
  locale: string,
  layer: DictionaryLayer,
  duplicates: DuplicatePropertyIssue[],
  dictionaryFiles: Set<string>,
): void {
  dictionaryFiles.add(resolve(filePath));
  const tokens = tokenizeTs(readFileSync(filePath, "utf-8"));
  const { objects, duplicates: fileDups } = extractNamedObjects(tokens, filePath);
  if (layer.owned) duplicates.push(...fileDups);

  for (const node of objects.values()) {
    for (const [key, entry] of flattenObjectNode(node, objects)) {
      addEntryToLayer(layer, locale, key, {
        file: filePath,
        line: entry.line,
        value: entry.value,
        layer: layer.name,
      });
    }
  }
}

export function loadDictionaryDirLayer(
  dirPath: string,
  name: string,
  kind: DictionaryKind,
  owned: boolean,
  locales: readonly string[],
  duplicates: DuplicatePropertyIssue[],
  dictionaryFiles: Set<string>,
): DictionaryLayer | null {
  if (!existsSync(dirPath) || !statSync(dirPath).isDirectory()) return null;
  const layer = createEmptyLayer(name, kind, owned);
  let loadedAny = false;

  for (const locale of locales) {
    const subDir = join(dirPath, locale);
    if (existsSync(subDir) && statSync(subDir).isDirectory()) {
      for (const file of readdirSync(subDir).filter(isDictCodeFile).sort()) {
        loadSingleLocaleFile(join(subDir, file), locale, layer, duplicates, dictionaryFiles);
        loadedAny = true;
      }
      for (const ext of [".ts", ".js"]) {
        const agg = join(dirPath, `${locale}${ext}`);
        if (existsSync(agg)) dictionaryFiles.add(resolve(agg));
      }
      continue;
    }
    for (const ext of [".ts", ".js"]) {
      const candidate = join(dirPath, `${locale}${ext}`);
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        loadSingleLocaleFile(candidate, locale, layer, duplicates, dictionaryFiles);
        loadedAny = true;
        break;
      }
    }
  }

  return loadedAny ? layer : null;
}

export function loadLocaleMapFileLayer(
  filePath: string,
  name: string,
  kind: DictionaryKind,
  owned: boolean,
  locales: readonly string[],
  duplicates: DuplicatePropertyIssue[],
  dictionaryFiles: Set<string>,
): DictionaryLayer | null {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return null;
  dictionaryFiles.add(resolve(filePath));
  const tokens = tokenizeTs(readFileSync(filePath, "utf-8"));
  const { objects, duplicates: fileDups } = extractNamedObjects(tokens, filePath);
  if (owned) duplicates.push(...fileDups);

  const localeSet = new Set(locales);
  const layer = createEmptyLayer(name, kind, owned);
  let found = false;

  for (const node of objects.values()) {
    const localeMap = extractLocaleMapFromNode(node, objects, localeSet);
    if (!localeMap) continue;
    found = true;
    for (const [locale, flat] of localeMap) {
      for (const [key, entry] of flat) {
        addEntryToLayer(layer, locale, key, {
          file: filePath,
          line: entry.line,
          value: entry.value,
          layer: name,
        });
      }
    }
  }

  return found ? layer : null;
}
