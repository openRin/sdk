import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  I18nCheckConfig,
  I18nCheckMode,
  ResolvedI18nCheckConfig,
  RunI18nCheckOptions,
} from "./i18n-check-types.ts";

export const DEFAULT_LOCALES = ["en", "zh-CN", "zh-TW", "ja"] as const;
const DEFAULT_SCAN_CANDIDATES = ["packages", "plugins", "src", "apps"] as const;

function asStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function parseConfigObject(raw: unknown): I18nCheckConfig {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const mode = obj.mode === "sdk" || obj.mode === "app" ? obj.mode : undefined;
  return {
    mode,
    locales: asStringArray(obj.locales),
    dynamicPatterns: asStringArray(obj.dynamicPatterns),
    exportedKeys: asStringArray(obj.exportedKeys),
    allowUnusedKeys: asStringArray(obj.allowUnusedKeys),
    extraDictionaryPaths: asStringArray(obj.extraDictionaryPaths),
    scanDirs: asStringArray(obj.scanDirs),
  };
}

export async function loadI18nCheckConfig(
  root: string,
  options?: RunI18nCheckOptions,
): Promise<ResolvedI18nCheckConfig> {
  let fileConfig: I18nCheckConfig = {};

  const jsonPath = join(root, "i18n-check.config.json");
  if (existsSync(jsonPath)) {
    const parsed: unknown = JSON.parse(readFileSync(jsonPath, "utf-8"));
    fileConfig = parseConfigObject(parsed);
  } else {
    const rinConfigPath = join(root, "rin.config.ts");
    if (existsSync(rinConfigPath)) {
      try {
        const mod = (await import(pathToFileURL(rinConfigPath).href)) as {
          default?: { i18nCheck?: unknown };
        };
        if (mod.default?.i18nCheck) {
          fileConfig = parseConfigObject(mod.default.i18nCheck);
        }
      } catch {
        // Ignore if rin.config.ts cannot be dynamically imported in an isolated fixture
      }
    }
  }

  const override = options?.config ?? {};
  const isSdkRepo = existsSync(join(root, "packages/i18n/src/dictionaries"));
  const mode: I18nCheckMode = options?.sdk
    ? "sdk"
    : (override.mode ?? fileConfig.mode ?? (isSdkRepo ? "sdk" : "app"));

  const locales = override.locales ?? fileConfig.locales ?? DEFAULT_LOCALES;
  const defaultScanDirs = DEFAULT_SCAN_CANDIDATES.filter((dir) => existsSync(join(root, dir)));

  return {
    mode,
    locales,
    dynamicPatterns: override.dynamicPatterns ?? fileConfig.dynamicPatterns ?? [],
    exportedKeys: override.exportedKeys ?? fileConfig.exportedKeys ?? [],
    allowUnusedKeys: override.allowUnusedKeys ?? fileConfig.allowUnusedKeys ?? [],
    extraDictionaryPaths: override.extraDictionaryPaths ?? fileConfig.extraDictionaryPaths ?? [],
    scanDirs: override.scanDirs ?? fileConfig.scanDirs ?? defaultScanDirs,
  };
}
