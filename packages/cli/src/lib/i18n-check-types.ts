export type I18nCheckMode = "sdk" | "app";

export type DictionaryKind = "ui" | "server-error";

export interface I18nCheckConfig {
  readonly mode?: I18nCheckMode;
  readonly locales?: readonly string[];
  readonly dynamicPatterns?: readonly string[];
  readonly exportedKeys?: readonly string[];
  readonly allowUnusedKeys?: readonly string[];
  readonly extraDictionaryPaths?: readonly string[];
  readonly scanDirs?: readonly string[];
}

export interface ResolvedI18nCheckConfig {
  readonly mode: I18nCheckMode;
  readonly locales: readonly string[];
  readonly dynamicPatterns: readonly string[];
  readonly exportedKeys: readonly string[];
  readonly allowUnusedKeys: readonly string[];
  readonly extraDictionaryPaths: readonly string[];
  readonly scanDirs: readonly string[];
}

export interface KeyLocation {
  readonly file: string;
  readonly line: number;
  readonly value: string;
  readonly layer: string;
}

export interface DuplicatePropertyIssue {
  readonly file: string;
  readonly line: number;
  readonly firstLine: number;
  readonly path: string;
}

export interface DictionaryLayer {
  readonly name: string;
  readonly kind: DictionaryKind;
  readonly owned: boolean;
  /** locale -> flattened key -> first KeyLocation */
  readonly locales: Map<string, Map<string, KeyLocation>>;
  /** locale -> flattened key -> all KeyLocations across files in this layer */
  readonly occurrences: Map<string, Map<string, KeyLocation[]>>;
}

export interface CallSiteRef {
  readonly kind: DictionaryKind;
  readonly key: string;
  readonly file: string;
  readonly line: number;
  readonly source: string;
}

export type I18nCheckCategory =
  | "duplicate-in-file"
  | "duplicate-cross-file"
  | "duplicate-cross-layer"
  | "locale-parity"
  | "missing-key"
  | "unused-key"
  | "placeholder-mismatch"
  | "manifest-i18n"
  | "schema-i18n";

export interface I18nCheckIssue {
  readonly category: I18nCheckCategory;
  readonly message: string;
  readonly file?: string;
  readonly line?: number;
  readonly key?: string;
  readonly locale?: string;
}

export interface I18nCheckStats {
  readonly uiKeys: number;
  readonly serverErrorKeys: number;
  readonly scannedFiles: number;
  readonly callSites: number;
}

export interface I18nCheckResult {
  readonly ok: boolean;
  readonly mode: I18nCheckMode;
  readonly locales: readonly string[];
  readonly issues: readonly I18nCheckIssue[];
  readonly stats: I18nCheckStats;
}

export interface RunI18nCheckOptions {
  readonly sdk?: boolean;
  readonly config?: I18nCheckConfig;
}

export interface SourceRange {
  readonly start: number;
  readonly end: number;
}

export interface ParsedObjectEntry {
  readonly key: string;
  readonly line: number;
  readonly kind: "string" | "object" | "ref";
  readonly value?: string;
  readonly object?: ParsedObjectNode;
  readonly ref?: string;
}

export interface ParsedObjectNode {
  readonly startToken: number;
  readonly endToken: number;
  readonly entries: readonly ParsedObjectEntry[];
}
