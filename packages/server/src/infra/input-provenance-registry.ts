import type { SettingProvenanceRule, TableProvenanceRule } from "@openrin/plugin-kernel/server";

export type { SettingProvenanceRule, TableProvenanceRule };

const tableRules = new Map<symbol, TableProvenanceRule>();
const settingRules = new Map<symbol, SettingProvenanceRule>();
const privatePluginPrefixes = new Set<string>();

function normalizeRule<T extends TableProvenanceRule>(rule: T): T {
  return {
    ...rule,
    ...(rule.table ? { table: rule.table.trim().toLowerCase() } : {}),
    ...(rule.tablePrefix ? { tablePrefix: rule.tablePrefix.trim().toLowerCase() } : {}),
    ...(rule.entityIdColumns
      ? { entityIdColumns: rule.entityIdColumns.map((c) => c.trim().toLowerCase()) }
      : {}),
    ...(rule.slugLookupRowIdColumns
      ? { slugLookupRowIdColumns: rule.slugLookupRowIdColumns.map((c) => c.trim().toLowerCase()) }
      : {}),
    ...(rule.structuralColumns
      ? { structuralColumns: rule.structuralColumns.map((c) => c.trim().toLowerCase()) }
      : {}),
    ...(rule.listVisibleColumns
      ? { listVisibleColumns: rule.listVisibleColumns.map((c) => c.trim().toLowerCase()) }
      : {}),
    ...(rule.publicColumns
      ? { publicColumns: rule.publicColumns.map((c) => c.trim().toLowerCase()) }
      : {}),
    ...(rule.insertRequireColumn
      ? { insertRequireColumn: rule.insertRequireColumn.trim().toLowerCase() }
      : {}),
  };
}

export function registerTableProvenance(rule: TableProvenanceRule): () => void {
  const id = Symbol("table-provenance");
  tableRules.set(id, normalizeRule(rule));
  return () => {
    tableRules.delete(id);
  };
}

export function registerSettingProvenance(rule: SettingProvenanceRule): () => void {
  const id = Symbol("setting-provenance");
  settingRules.set(id, {
    ...rule,
    ...(rule.key ? { key: rule.key.trim() } : {}),
    ...(rule.keyPrefix ? { keyPrefix: rule.keyPrefix.trim() } : {}),
  });
  return () => {
    settingRules.delete(id);
  };
}

export function registerPrivatePluginPrefix(prefix: string): void {
  const normalized = prefix.trim().toLowerCase();
  if (normalized) {
    privatePluginPrefixes.add(normalized);
  }
}

export function resetProvenanceRegistry(): void {
  tableRules.clear();
  settingRules.clear();
  privatePluginPrefixes.clear();
}

export function findTableProvenanceRule(table: string): TableProvenanceRule | undefined {
  const normalized = table.trim().toLowerCase();
  if (!normalized) return undefined;
  let prefixMatch: TableProvenanceRule | undefined;
  for (const rule of tableRules.values()) {
    if (rule.table && rule.table === normalized) return rule;
    if (!prefixMatch && rule.tablePrefix && normalized.startsWith(rule.tablePrefix)) {
      prefixMatch = rule;
    }
  }
  if (prefixMatch) return prefixMatch;
  for (const prefix of privatePluginPrefixes) {
    if (normalized.startsWith(prefix)) {
      return { tablePrefix: prefix, ignore: true, privateFallback: true };
    }
  }
  return undefined;
}

export function findTablesForEntityTag(tag: string): string[] {
  const trimmed = tag.trim();
  if (!trimmed) return [];
  const tables = new Set<string>();
  for (const rule of tableRules.values()) {
    if (rule.table && rule.entityTagPrefix && trimmed.startsWith(`${rule.entityTagPrefix}:`)) {
      tables.add(rule.table);
    }
  }
  return [...tables];
}

export function isRegisteredIgnoredTable(table: string): boolean {
  return Boolean(findTableProvenanceRule(table)?.ignore);
}

export function isRegisteredStructuralTable(table: string): boolean {
  return Boolean(findTableProvenanceRule(table)?.structural);
}

export function isRegisteredPrivateTable(table: string): boolean {
  const rule = findTableProvenanceRule(table);
  return Boolean(rule?.privateFallback || rule?.ignore);
}

export function isRegisteredStructuralSetting(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  for (const rule of settingRules.values()) {
    if (rule.key && rule.key === trimmed && rule.structural) return true;
    if (rule.keyPrefix && trimmed.startsWith(rule.keyPrefix) && rule.structural) return true;
  }
  return false;
}

export function isRegisteredPrivateSetting(key: string): boolean {
  const trimmed = key.trim().toLowerCase();
  if (!trimmed) return false;
  for (const rule of settingRules.values()) {
    const ruleKey = rule.key?.toLowerCase();
    const rulePrefix = rule.keyPrefix?.toLowerCase();
    if (ruleKey && ruleKey === trimmed && rule.privateFallback) return true;
    if (rulePrefix && trimmed.startsWith(rulePrefix) && rule.privateFallback) return true;
  }
  return false;
}
