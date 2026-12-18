import { relative, resolve } from "node:path";
import { loadI18nCheckConfig } from "./i18n-check-config.ts";
import { discoverStaticLayers } from "./i18n-check-discover.ts";
import { scanWorkspaceSources } from "./i18n-check-scanner.ts";
import { auditManifestsAndSchemas } from "./i18n-check-schemas.ts";
import type {
  DictionaryLayer,
  DuplicatePropertyIssue,
  I18nCheckIssue,
  I18nCheckResult,
  KeyLocation,
  RunI18nCheckOptions,
} from "./i18n-check-types.ts";

export { loadI18nCheckConfig } from "./i18n-check-config.ts";
export type * from "./i18n-check-types.ts";

export function extractPlaceholders(template: string): string[] {
  const found = new Set<string>();
  const regex = /\{\{([A-Za-z0-9_]+)\}\}|\{([A-Za-z0-9_]+)\}/g;
  for (const match of template.matchAll(regex)) {
    found.add(match[0]);
  }
  return [...found].sort();
}

function relPath(root: string, file: string): string {
  const rel = relative(root, file);
  return rel && !rel.startsWith("..") ? rel : file;
}

function checkDuplicates(
  root: string,
  layers: readonly DictionaryLayer[],
  inFileDups: readonly DuplicatePropertyIssue[],
  baseLocale: string,
  issues: I18nCheckIssue[],
): void {
  // 1a. In-file duplicate property keys
  for (const dup of inFileDups) {
    issues.push({
      category: "duplicate-in-file",
      file: relPath(root, dup.file),
      line: dup.line,
      key: dup.path,
      message: `Duplicate object key "${dup.path}" (first defined on line ${dup.firstLine})`,
    });
  }

  // 1b. Cross-file collisions within the same layer & locale
  for (const layer of layers) {
    if (!layer.owned) continue;
    for (const [locale, occMap] of layer.occurrences) {
      for (const [key, list] of occMap) {
        if (list.length <= 1) continue;
        const first = list[0]!;
        for (let i = 1; i < list.length; i += 1) {
          const dup = list[i]!;
          issues.push({
            category: "duplicate-cross-file",
            file: relPath(root, dup.file),
            line: dup.line,
            key,
            locale,
            message: `Key "${key}" in locale "${locale}" (${layer.name}) collides with ${relPath(root, first.file)}:${first.line}`,
          });
        }
      }
    }
  }

  // 1c. Cross-layer shadowing / duplication (check external layers first so owned layers report cleanly)
  const ordered = [...layers].sort((a, b) => Number(a.owned) - Number(b.owned));
  for (const kind of ["ui", "server-error"] as const) {
    const seen = new Map<string, { layer: DictionaryLayer; loc: KeyLocation }>();
    for (const layer of ordered) {
      if (layer.kind !== kind) continue;
      const keys = collectLayerRepresentativeKeys(layer, baseLocale);
      for (const [key, loc] of keys) {
        const prev = seen.get(key);
        if (prev) {
          if (layer.owned || prev.layer.owned) {
            issues.push({
              category: "duplicate-cross-layer",
              file: relPath(root, loc.file),
              line: loc.line,
              key,
              message: `Key "${key}" in layer "${layer.name}" duplicates/shadows "${prev.layer.name}" (${relPath(root, prev.loc.file)}:${prev.loc.line})`,
            });
          }
        } else {
          seen.set(key, { layer, loc });
        }
      }
    }
  }
}

function collectLayerRepresentativeKeys(
  layer: DictionaryLayer,
  baseLocale: string,
): Map<string, KeyLocation> {
  const out = new Map<string, KeyLocation>();
  const baseMap = layer.locales.get(baseLocale);
  if (baseMap) {
    for (const [k, loc] of baseMap) out.set(k, loc);
  }
  for (const locMap of layer.locales.values()) {
    for (const [k, loc] of locMap) {
      if (!out.has(k)) out.set(k, loc);
    }
  }
  return out;
}

function checkLocaleParityAndPlaceholders(
  root: string,
  layers: readonly DictionaryLayer[],
  locales: readonly string[],
  baseLocale: string,
  issues: I18nCheckIssue[],
): void {
  for (const layer of layers) {
    if (!layer.owned) continue;
    const baseMap = layer.locales.get(baseLocale) ?? new Map<string, KeyLocation>();

    for (const locale of locales) {
      const locMap = layer.locales.get(locale) ?? new Map<string, KeyLocation>();

      // Missing keys in this locale compared to baseLocale
      for (const [key, baseLoc] of baseMap) {
        const entry = locMap.get(key);
        if (!entry) {
          issues.push({
            category: "locale-parity",
            file: relPath(root, baseLoc.file),
            line: baseLoc.line,
            key,
            locale,
            message: `Locale "${locale}" is missing key "${key}" in layer "${layer.name}" (defined in "${baseLocale}")`,
          });
          continue;
        }
        // Check 4: placeholder parity against baseLocale
        if (locale !== baseLocale) {
          const expected = extractPlaceholders(baseLoc.value);
          const actual = extractPlaceholders(entry.value);
          if (expected.join(",") !== actual.join(",")) {
            issues.push({
              category: "placeholder-mismatch",
              file: relPath(root, entry.file),
              line: entry.line,
              key,
              locale,
              message: `Placeholder mismatch for "${key}" in "${locale}": expected [${expected.join(", ") || "none"}], found [${actual.join(", ") || "none"}] (vs "${baseLocale}")`,
            });
          }
        }
      }

      // Extra keys or empty values in this locale
      for (const [key, entry] of locMap) {
        if (entry.value.trim().length === 0) {
          issues.push({
            category: "locale-parity",
            file: relPath(root, entry.file),
            line: entry.line,
            key,
            locale,
            message: `Key "${key}" in locale "${locale}" (${layer.name}) has an empty translation value`,
          });
        }
        if (locale !== baseLocale && !baseMap.has(key)) {
          issues.push({
            category: "locale-parity",
            file: relPath(root, entry.file),
            line: entry.line,
            key,
            locale,
            message: `Locale "${locale}" defines extra key "${key}" in layer "${layer.name}" not present in "${baseLocale}"`,
          });
        }
      }
    }
  }
}

export async function runI18nCheck(
  cwd: string,
  options?: RunI18nCheckOptions,
): Promise<I18nCheckResult> {
  const root = resolve(cwd);
  const config = await loadI18nCheckConfig(root, options);
  const baseLocale = config.locales.includes("en") ? "en" : (config.locales[0] ?? "en");

  const inFileDups: DuplicatePropertyIssue[] = [];
  const dictionaryFiles = new Set<string>();
  const staticLayers = discoverStaticLayers(root, config, inFileDups, dictionaryFiles);
  const scan = scanWorkspaceSources(root, config, dictionaryFiles);
  inFileDups.push(...scan.duplicates);

  const allLayers = [...staticLayers, ...scan.inlineLayers];
  const issues: I18nCheckIssue[] = [];

  // Check 1: Duplicated keys (in-file, cross-file, cross-layer)
  checkDuplicates(root, allLayers, inFileDups, baseLocale, issues);

  // Check 2a & Check 4: Locale parity & placeholder parity
  checkLocaleParityAndPlaceholders(root, allLayers, config.locales, baseLocale, issues);

  // Build combined valid key sets for Check 2b
  const allUiKeys = new Set<string>();
  const allServerErrorKeys = new Set<string>();
  for (const layer of allLayers) {
    const target = layer.kind === "ui" ? allUiKeys : allServerErrorKeys;
    for (const locMap of layer.locales.values()) {
      for (const key of locMap.keys()) target.add(key);
    }
  }

  // Check 2b: Missing call-site keys
  const usedKeys = new Set<string>(scan.referencedLiterals);
  for (const ref of scan.callSites) {
    usedKeys.add(ref.key);
    const validSet = ref.kind === "ui" ? allUiKeys : allServerErrorKeys;
    if (!validSet.has(ref.key)) {
      issues.push({
        category: "missing-key",
        file: relPath(root, ref.file),
        line: ref.line,
        key: ref.key,
        message: `Missing ${ref.kind === "ui" ? "UI translation" : "server error"} key "${ref.key}" in ${ref.source}`,
      });
    }
  }

  // Check 3: Unused keys in owned layers
  const allowedUnused = new Set([...config.exportedKeys, ...config.allowUnusedKeys]);
  const dynamicRegexes = config.dynamicPatterns.map((pattern) => new RegExp(pattern));
  for (const layer of allLayers) {
    if (!layer.owned) continue;
    const keys = collectLayerRepresentativeKeys(layer, baseLocale);
    for (const [key, loc] of keys) {
      if (usedKeys.has(key) || allowedUnused.has(key)) continue;
      if (dynamicRegexes.some((re) => re.test(key))) continue;
      issues.push({
        category: "unused-key",
        file: relPath(root, loc.file),
        line: loc.line,
        key,
        message: `Unused ${layer.kind === "ui" ? "UI translation" : "server error"} key "${key}" in layer "${layer.name}"`,
      });
    }
  }

  // Check 5: Plugin manifests (rin.plugin.json) & declarative schemas
  auditManifestsAndSchemas(root, config, baseLocale, allLayers, issues);

  return {
    ok: issues.length === 0,
    mode: config.mode,
    locales: config.locales,
    issues,
    stats: {
      uiKeys: allUiKeys.size,
      serverErrorKeys: allServerErrorKeys.size,
      scannedFiles: scan.scannedFiles,
      callSites: scan.callSites.length,
    },
  };
}

export function formatI18nCheckReport(result: I18nCheckResult): string {
  const lines: string[] = [];
  const header = `[check-i18n] mode=${result.mode} locales=[${result.locales.join(", ")}] uiKeys=${result.stats.uiKeys} serverErrorKeys=${result.stats.serverErrorKeys} scannedFiles=${result.stats.scannedFiles} callSites=${result.stats.callSites}`;
  lines.push(header);

  if (result.ok) {
    lines.push("✓ All i18n checks passed (0 issues).");
    return lines.join("\n");
  }

  const byCategory = new Map<string, I18nCheckIssue[]>();
  for (const issue of result.issues) {
    const list = byCategory.get(issue.category) ?? [];
    list.push(issue);
    byCategory.set(issue.category, list);
  }

  for (const [category, list] of byCategory) {
    lines.push(`\n[${category}] (${list.length})`);
    for (const item of list) {
      const loc = item.file ? `${item.file}${item.line ? `:${item.line}` : ""}` : "";
      lines.push(`  - ${loc ? `${loc} ` : ""}${item.message}`);
    }
  }

  lines.push(`\n✗ Found ${result.issues.length} i18n issue(s).`);
  return lines.join("\n");
}
