import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { tokenizeTs } from "./i18n-check-lexer.ts";
import { extractFileSchemaTargets } from "./i18n-check-schema-ast.ts";
import { auditSchemaTarget, type SchemaAuditCtx } from "./i18n-check-schema-rules.ts";
import type {
  DictionaryLayer,
  I18nCheckIssue,
  ResolvedI18nCheckConfig,
} from "./i18n-check-types.ts";

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".rin",
  ".rin-plugins",
  ".wrangler",
  ".turbo",
  ".vite",
  ".git",
  "__tests__",
  "tests",
  "coverage",
]);

function relPath(root: string, file: string): string {
  const rel = relative(root, file);
  return rel && !rel.startsWith("..") ? rel : file;
}

function discoverManifests(root: string): string[] {
  const out: string[] = [];
  const rootManifest = join(root, "rin.plugin.json");
  if (existsSync(rootManifest) && statSync(rootManifest).isFile()) out.push(rootManifest);
  for (const parent of ["packages", "plugins"]) {
    const dir = join(root, parent);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    for (const entry of readdirSync(dir).sort()) {
      const m = join(dir, entry, "rin.plugin.json");
      if (existsSync(m) && statSync(m).isFile()) out.push(m);
    }
  }
  return out;
}

function isTsSourceFile(name: string): boolean {
  if (
    name.endsWith(".d.ts") ||
    name.endsWith(".test.ts") ||
    name.endsWith(".test.tsx") ||
    name.endsWith(".spec.ts") ||
    name.endsWith(".spec.tsx")
  ) {
    return false;
  }
  return name.endsWith(".ts") || name.endsWith(".tsx");
}

function walkTsFiles(dir: string, out: string[]): void {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
  for (const entry of readdirSync(dir).sort()) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkTsFiles(full, out);
    else if (st.isFile() && isTsSourceFile(entry)) out.push(full);
  }
}

function auditManifestFile(
  root: string,
  manifestPath: string,
  nonBaseLocales: readonly string[],
  configSchemaFiles: Set<string>,
  issues: I18nCheckIssue[],
): void {
  const file = relPath(root, manifestPath);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf-8")) as Record<string, unknown>;
  } catch {
    return;
  }
  const id = typeof parsed.id === "string" && parsed.id.trim() ? parsed.id.trim() : file;
  if (typeof parsed.configSchema === "string" && parsed.configSchema.trim()) {
    configSchemaFiles.add(resolve(dirname(manifestPath), parsed.configSchema.trim()));
  }
  const rawI18n = parsed.i18n;
  if (!rawI18n || typeof rawI18n !== "object" || Array.isArray(rawI18n)) {
    issues.push({
      category: "manifest-i18n",
      file,
      key: `${id}.i18n`,
      message: `Manifest "${id}" is missing top-level "i18n" translations for [${nonBaseLocales.join(", ")}]`,
    });
    return;
  }
  const i18nMap = rawI18n as Record<string, unknown>;
  const hasDesc = typeof parsed.description === "string" && parsed.description.trim().length > 0;
  for (const loc of nonBaseLocales) {
    const entry = i18nMap[loc] as Record<string, unknown> | undefined;
    if (typeof entry?.name !== "string" || entry.name.trim().length === 0) {
      issues.push({
        category: "manifest-i18n",
        file,
        key: `${id}.name`,
        locale: loc,
        message: `Manifest "${id}" is missing "${loc}" name translation`,
      });
    }
    if (
      hasDesc &&
      (typeof entry?.description !== "string" || entry.description.trim().length === 0)
    ) {
      issues.push({
        category: "manifest-i18n",
        file,
        key: `${id}.description`,
        locale: loc,
        message: `Manifest "${id}" is missing "${loc}" description translation`,
      });
    }
  }
}

export function auditManifestsAndSchemas(
  root: string,
  config: ResolvedI18nCheckConfig,
  baseLocale: string,
  allLayers: readonly DictionaryLayer[],
  issues: I18nCheckIssue[],
): void {
  const nonBaseLocales = config.locales.filter((l) => l !== baseLocale);
  const configSchemaFiles = new Set<string>();

  for (const manifestPath of discoverManifests(root)) {
    auditManifestFile(root, manifestPath, nonBaseLocales, configSchemaFiles, issues);
  }

  const files: string[] = [];
  for (const relDir of config.scanDirs) walkTsFiles(resolve(root, relDir), files);
  for (const entry of readdirSync(root).sort()) {
    if (!entry.endsWith(".config.ts") && isTsSourceFile(entry)) {
      const full = join(root, entry);
      if (statSync(full).isFile()) files.push(full);
    }
  }

  const uiLayers = allLayers.filter((l) => l.kind === "ui");
  for (const file of [...new Set(files.map((f) => resolve(f)))]) {
    const tokens = tokenizeTs(readFileSync(file, "utf-8"), { jsx: file.endsWith(".tsx") });
    const extracted = extractFileSchemaTargets(tokens, {
      defaultExportAsPluginConfig: configSchemaFiles.has(file),
    });
    if (extracted.targets.length === 0) continue;
    const ctx: SchemaAuditCtx = {
      file: relPath(root, file),
      locales: config.locales,
      nonBaseLocales,
      uiLayers,
      named: extracted.namedValues,
      issues,
      seen: new Set(),
    };
    for (const target of extracted.targets) {
      auditSchemaTarget(ctx, target.kind, target.value);
    }
  }
}
