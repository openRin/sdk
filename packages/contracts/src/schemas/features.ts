import type { LocalizedMetaMap } from "../i18n/localized-meta.ts";

export type FeatureId = string;

export type FeatureSlot =
  "header:actions" | "nav:primary" | "admin:sidebar" | "admin:dashboard" | (string & {});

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
  version?: string;
}

export type ModuleStateMap = Record<string, boolean>;

export const BUILTIN_FEATURE_MANIFESTS: readonly FeatureManifest[] = [];
