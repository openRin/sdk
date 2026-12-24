import {
  type LocalizedMetaMap,
  type OfficialPluginCatalogDTO,
  type OfficialPluginCatalogItemDTO,
  PLUGIN_ID_REGEX,
} from "@openrin/contracts";
import { normalizeRepoKey } from "../admin/official-catalog-helpers.ts";
import { normalizePluginRepoSpec } from "./github-app-auth.ts";

export const DEFAULT_OFFICIAL_CATALOG_URL = "https://docs.openrin.org/plugins.json";
export const DEFAULT_DOCS_BASE_URL = "https://docs.openrin.org";

const TTL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 10_000;
const MAX_CACHE_ENTRIES = 4;
const MAX_CATALOG_BYTES = 128 * 1024;
const MAX_CATALOG_ITEMS = 200;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

interface CachedCatalogEntry {
  generatedAt: string;
  docsBaseUrl: string;
  plugins: OfficialPluginCatalogItemDTO[];
  checkedAt: string;
  expiresAt: number;
}

const catalogCache = new Map<string, CachedCatalogEntry>();

export function clearOfficialCatalogCache(): void {
  catalogCache.clear();
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function sanitizeDocsBaseUrl(raw: unknown): string {
  const candidate = asNonEmptyString(raw);
  if (!candidate) return DEFAULT_DOCS_BASE_URL;
  try {
    const parsed = new URL(candidate);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return DEFAULT_DOCS_BASE_URL;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return DEFAULT_DOCS_BASE_URL;
  }
}

function sanitizeDocsPath(raw: unknown): string | undefined {
  const candidate = asNonEmptyString(raw);
  if (!candidate?.startsWith("/") || candidate.startsWith("//") || candidate.includes("\\")) {
    return undefined;
  }
  return candidate.split("/").some((seg) => seg === "..") ? undefined : candidate;
}

function sanitizeRepoUrl(raw: unknown, repo: string): string | undefined {
  const candidate = asNonEmptyString(raw);
  if (!candidate?.startsWith("https://github.com/")) return undefined;
  try {
    const parsed = new URL(candidate);
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname !== "github.com" ||
      parsed.username ||
      parsed.password
    ) {
      return undefined;
    }
    const lowerPath = parsed.pathname.toLowerCase();
    const expectedPrefix = `/${repo.toLowerCase()}`;
    if (lowerPath !== expectedPrefix && !lowerPath.startsWith(`${expectedPrefix}/`)) {
      return undefined;
    }
    return candidate;
  } catch {
    return undefined;
  }
}

function sanitizeI18nMap(raw: unknown): LocalizedMetaMap | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: LocalizedMetaMap = Object.create(null) as LocalizedMetaMap;
  let count = 0;

  for (const [locale, value] of Object.entries(raw as Record<string, unknown>)) {
    const cleanLocale = locale.trim();
    if (!cleanLocale || UNSAFE_KEYS.has(cleanLocale)) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    const name = asNonEmptyString(record.name);
    const description = asNonEmptyString(record.description);
    if (!name && !description) continue;
    const entry: { name?: string; description?: string } = {};
    if (name) entry.name = name;
    if (description) entry.description = description;
    out[cleanLocale] = entry;
    count++;
  }

  return count > 0 ? out : undefined;
}

async function readResponseTextWithCap(res: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = res.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Official catalog exceeds maximum size (${maxBytes} bytes)`);
    }
  }

  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Official catalog exceeds maximum size (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export function parseOfficialPluginCatalog(raw: unknown): {
  generatedAt: string;
  docsBaseUrl: string;
  plugins: OfficialPluginCatalogItemDTO[];
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Official plugin catalog payload must be an object");
  }

  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== 1) {
    throw new Error(
      `Unsupported official plugin catalog schemaVersion: ${String(record.schemaVersion)}`,
    );
  }
  if (!Array.isArray(record.plugins)) {
    throw new Error("Official plugin catalog 'plugins' must be an array");
  }
  if (record.plugins.length > MAX_CATALOG_ITEMS) {
    throw new Error(`Official plugin catalog exceeds item limit (${MAX_CATALOG_ITEMS})`);
  }

  const seen = new Set<string>();
  const plugins: OfficialPluginCatalogItemDTO[] = [];

  for (const rawItem of record.plugins) {
    const parsedItem = parseCatalogItem(rawItem);
    if (seen.has(parsedItem.id)) continue;
    seen.add(parsedItem.id);
    plugins.push(parsedItem);
  }

  return {
    generatedAt: asNonEmptyString(record.generatedAt) ?? "",
    docsBaseUrl: sanitizeDocsBaseUrl(record.docsBaseUrl),
    plugins,
  };
}

function parseCatalogItem(rawItem: unknown): OfficialPluginCatalogItemDTO {
  if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
    throw new Error("Official plugin catalog entry must be an object");
  }
  const item = rawItem as Record<string, unknown>;
  const id = asNonEmptyString(item.id);
  if (!id || !PLUGIN_ID_REGEX.test(id)) {
    throw new Error(`Invalid catalog plugin id: ${String(item.id)}`);
  }
  if (item.kind !== "plugin" && item.kind !== "theme") {
    throw new Error(`Invalid catalog plugin kind for "${id}": ${String(item.kind)}`);
  }
  const repoRaw = asNonEmptyString(item.repo);
  const normalizedRepo = repoRaw ? normalizePluginRepoSpec(repoRaw) : null;
  if (!normalizedRepo || normalizedRepo.startsWith("builtin:")) {
    throw new Error(`Invalid catalog repo for "${id}": ${String(item.repo)}`);
  }
  const name = asNonEmptyString(item.name);
  if (!name) throw new Error(`Missing catalog name for "${id}"`);
  const docsPath = sanitizeDocsPath(item.docsPath);
  if (!docsPath) throw new Error(`Invalid catalog docsPath for "${id}"`);
  const repo = normalizedRepo.split("#")[0]!;
  const repoUrl = sanitizeRepoUrl(item.repoUrl, repo);
  if (!repoUrl) throw new Error(`Invalid catalog repoUrl for "${id}"`);

  const ref = asNonEmptyString(item.ref) ?? "main";
  const specRaw = asNonEmptyString(item.spec);
  const normalizedSpec = specRaw ? normalizePluginRepoSpec(specRaw) : null;
  let spec = `${repo}#${ref}`;
  if (specRaw) {
    if (!normalizedSpec || normalizedSpec.startsWith("builtin:")) {
      throw new Error(`Invalid catalog spec for "${id}": ${String(item.spec)}`);
    }
    if (normalizeRepoKey(normalizedSpec) !== normalizeRepoKey(repo)) {
      throw new Error(`Catalog spec "${normalizedSpec}" does not match repo "${repo}" for "${id}"`);
    }
    spec = normalizedSpec;
  }
  const description = typeof item.description === "string" ? item.description.trim() : "";
  const version = asNonEmptyString(item.version);
  const author = asNonEmptyString(item.author);
  const i18n = sanitizeI18nMap(item.i18n);

  return {
    id,
    kind: item.kind,
    repo,
    ref,
    spec,
    name,
    description,
    docsPath,
    repoUrl,
    ...(version ? { version } : {}),
    ...(author ? { author } : {}),
    ...(i18n ? { i18n } : {}),
  };
}

export async function fetchOfficialPluginCatalog(options?: {
  refresh?: boolean;
  catalogUrl?: string;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<OfficialPluginCatalogDTO> {
  const url = options?.catalogUrl || DEFAULT_OFFICIAL_CATALOG_URL;
  const now = options?.now ?? Date.now();
  const cached = catalogCache.get(url);

  if (!options?.refresh && cached && cached.expiresAt > now) {
    return {
      schemaVersion: 1,
      generatedAt: cached.generatedAt,
      docsBaseUrl: cached.docsBaseUrl,
      plugins: cached.plugins,
      checkedAt: cached.checkedAt,
    };
  }

  const checkedAt = new Date(now).toISOString();
  const fail = (fetchError: string): OfficialPluginCatalogDTO => ({
    schemaVersion: 1,
    generatedAt: cached?.generatedAt ?? "",
    docsBaseUrl: cached?.docsBaseUrl ?? DEFAULT_DOCS_BASE_URL,
    plugins: cached?.plugins ?? [],
    checkedAt,
    fetchError,
  });

  try {
    const res = await (options?.fetchImpl ?? fetch)(url, {
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      return fail(`Official plugin catalog returned unexpected redirect (HTTP ${res.status})`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return fail(`Official plugin catalog returned HTTP ${res.status}`);
    }

    const text = await readResponseTextWithCap(res, MAX_CATALOG_BYTES);
    const parsedJson: unknown = JSON.parse(text);
    const validated = parseOfficialPluginCatalog(parsedJson);

    if (catalogCache.size >= MAX_CACHE_ENTRIES && !catalogCache.has(url)) {
      const oldest = catalogCache.keys().next().value;
      if (oldest !== undefined) catalogCache.delete(oldest);
    }
    catalogCache.set(url, {
      ...validated,
      checkedAt,
      expiresAt: now + TTL_MS,
    });

    return {
      schemaVersion: 1,
      ...validated,
      checkedAt,
    };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Failed to fetch official plugin catalog");
  }
}
