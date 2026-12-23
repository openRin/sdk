import {
  type OfficialPluginCatalogItemDTO,
  type PluginRuntimeInfoDTO,
  resolveLocalizedMetadata,
} from "@openrin/contracts";

export type ExtensionFilter = "all" | "installed" | "available";

export type UnifiedExtensionEntry =
  | {
      kind: "installed";
      plugin: PluginRuntimeInfoDTO;
      catalogItem?: OfficialPluginCatalogItemDTO;
      deploySpec?: string;
    }
  | {
      kind: "catalog";
      item: OfficialPluginCatalogItemDTO;
      pendingSpec?: string;
    };

export function normalizeRepoKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase().startsWith("builtin:")) return "";
  let cleaned = trimmed;
  if (cleaned.startsWith("https://github.com/")) {
    cleaned = cleaned.slice("https://github.com/".length);
  } else if (cleaned.startsWith("http://github.com/")) {
    cleaned = cleaned.slice("http://github.com/".length);
  } else if (cleaned.includes("://")) {
    return "";
  }
  const hashIdx = cleaned.indexOf("#");
  if (hashIdx !== -1) cleaned = cleaned.slice(0, hashIdx);
  const atIdx = cleaned.indexOf("@");
  if (atIdx !== -1) cleaned = cleaned.slice(0, atIdx);
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length < 2) return "";
  return `${parts[0]}/${parts[1]}`.toLowerCase();
}

export function findMatchingDeploySpec(
  deploySpecs: readonly string[],
  repoOrSpec: string,
): string | undefined {
  const targetKey = normalizeRepoKey(repoOrSpec);
  if (!targetKey) return undefined;
  return deploySpecs.find((spec) => normalizeRepoKey(spec) === targetKey);
}

export function buildOfficialDocsUrl(
  docsBaseUrl: string,
  docsPath: string,
  locale: string,
): string {
  const base = (docsBaseUrl || "https://docs.openrin.org").replace(/\/+$/, "");
  const cleanPath = docsPath.startsWith("/") ? docsPath : `/${docsPath}`;
  const isZh = locale.toLowerCase().startsWith("zh");
  return isZh ? `${base}${cleanPath}` : `${base}/en${cleanPath}`;
}

export function matchesCatalogSearch(
  item: OfficialPluginCatalogItemDTO,
  query: string,
  locale: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const localized = resolveLocalizedMetadata(item, locale);
  const fields: string[] = [
    item.id,
    item.name,
    item.description,
    item.repo,
    localized.name,
    localized.description,
  ];
  if (item.i18n) {
    for (const meta of Object.values(item.i18n)) {
      if (meta?.name) fields.push(meta.name);
      if (meta?.description) fields.push(meta.description);
    }
  }
  return fields.some((field) => field.toLowerCase().includes(needle));
}

export function buildUnifiedExtensionsList(input: {
  allPlugins: readonly PluginRuntimeInfoDTO[];
  communityPlugins: readonly PluginRuntimeInfoDTO[];
  catalogItems: readonly OfficialPluginCatalogItemDTO[];
  deploySpecs: readonly string[];
  filter: ExtensionFilter;
  searchQuery: string;
  locale: string;
  matchesRuntimePlugin: (plugin: PluginRuntimeInfoDTO, query: string) => boolean;
}): UnifiedExtensionEntry[] {
  const query = input.searchQuery.trim();
  const installedIds = new Set(input.allPlugins.map((p) => p.id));
  const catalogById = new Map(input.catalogItems.map((item) => [item.id, item]));

  const installedEntries: UnifiedExtensionEntry[] = [];
  if (input.filter !== "available") {
    for (const plugin of input.communityPlugins) {
      const catalogItem = catalogById.get(plugin.id);
      const matches =
        !query ||
        input.matchesRuntimePlugin(plugin, query) ||
        (catalogItem ? matchesCatalogSearch(catalogItem, query, input.locale) : false);
      if (!matches) continue;
      const deploySpec = catalogItem
        ? findMatchingDeploySpec(input.deploySpecs, catalogItem.repo)
        : undefined;
      installedEntries.push({
        kind: "installed",
        plugin,
        catalogItem,
        deploySpec,
      });
    }
  }

  const pendingEntries: UnifiedExtensionEntry[] = [];
  const availableEntries: UnifiedExtensionEntry[] = [];
  if (input.filter !== "installed") {
    for (const item of input.catalogItems) {
      if (installedIds.has(item.id)) continue;
      if (query && !matchesCatalogSearch(item, query, input.locale)) continue;
      const pendingSpec = findMatchingDeploySpec(input.deploySpecs, item.repo);
      if (pendingSpec) {
        pendingEntries.push({ kind: "catalog", item, pendingSpec });
      } else {
        availableEntries.push({ kind: "catalog", item });
      }
    }
  }

  return [...installedEntries, ...pendingEntries, ...availableEntries];
}

export function countOfficialCatalogMatches(input: {
  allPlugins: readonly PluginRuntimeInfoDTO[];
  catalogItems: readonly OfficialPluginCatalogItemDTO[];
  searchQuery: string;
  locale: string;
}): number {
  const query = input.searchQuery.trim();
  if (!query) return 0;
  const installedIds = new Set(input.allPlugins.map((p) => p.id));
  let count = 0;
  for (const item of input.catalogItems) {
    if (installedIds.has(item.id)) continue;
    if (matchesCatalogSearch(item, query, input.locale)) count++;
  }
  return count;
}
