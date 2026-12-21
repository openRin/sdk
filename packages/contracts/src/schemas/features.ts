import type { LocalizedMetaMap } from "../i18n/localized-meta.ts";

export type FeatureId = string;

export type FeatureSlot =
  | "head:extra"
  | "header:actions"
  | "page:banner"
  | "page:before-main"
  | "page:sidebar-left"
  | "page:sidebar-right"
  | "page:after-main"
  | "footer:extra"
  | "body:end"
  | (string & {});

export interface FeatureManifest {
  id: string;
  name: string;
  description: string;
  i18n?: LocalizedMetaMap;
  defaultEnabled: boolean;
  slots: readonly FeatureSlot[];
  navPath?: string;
  community?: boolean;
  locked?: boolean;
  /** Whether toggling this plugin affects public SSR output (defaults to `true` when omitted). */
  affectsPublicSite?: boolean;
  /** Whether this plugin renders user prose requiring the client prose enhancer (defaults to `false`). */
  usesProseEnhancer?: boolean;
  version?: string;
}

export type ModuleStateMap = Record<string, boolean>;

export const BUILTIN_FEATURE_MANIFESTS: readonly FeatureManifest[] = [];
