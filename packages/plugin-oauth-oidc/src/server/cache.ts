import { SETTING_KEYS } from "@openrin/core";
import { migrateLegacyGitHubConfig } from "../lib/legacy-github.ts";
import { DEFAULT_OAUTH_OIDC_CONFIG, normalizeStoredConfig } from "../lib/normalize.ts";
import { OAUTH_OIDC_SETTING_KEY, type StoredGenericOAuthConfig } from "../lib/types.ts";

interface CachedOAuthOidcConfig {
  readonly value: StoredGenericOAuthConfig;
  readonly expiresAt: number;
}

const OAUTH_OIDC_CONFIG_CACHE_TTL_MS = 30_000;
const configCache = new WeakMap<object, CachedOAuthOidcConfig>();
const inFlight = new WeakMap<object, Promise<StoredGenericOAuthConfig>>();

function toWeakMapKey(candidate: unknown): object | null {
  return candidate !== null && typeof candidate === "object" ? candidate : null;
}

export function invalidateOAuthOidcConfigCache(db?: unknown): void {
  const key = toWeakMapKey(db);
  if (key) {
    configCache.delete(key);
    inFlight.delete(key);
  }
}

function parseStoredFromMap(byKey: ReadonlyMap<string, string>): StoredGenericOAuthConfig {
  const primaryJson = byKey.get(OAUTH_OIDC_SETTING_KEY);
  if (primaryJson !== undefined) {
    try {
      return normalizeStoredConfig(JSON.parse(primaryJson));
    } catch {
      return DEFAULT_OAUTH_OIDC_CONFIG;
    }
  }

  const legacyJson = byKey.get(SETTING_KEYS.OAUTH_GITHUB);
  if (legacyJson !== undefined) {
    try {
      return migrateLegacyGitHubConfig(JSON.parse(legacyJson)) ?? DEFAULT_OAUTH_OIDC_CONFIG;
    } catch {
      return DEFAULT_OAUTH_OIDC_CONFIG;
    }
  }

  return DEFAULT_OAUTH_OIDC_CONFIG;
}

export async function loadOAuthOidcConfigWithLegacyFallback(
  db: D1Database,
): Promise<StoredGenericOAuthConfig> {
  const res = await db
    .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
    .bind(OAUTH_OIDC_SETTING_KEY, SETTING_KEYS.OAUTH_GITHUB)
    .all<{ key: string; value_json: string }>();
  const byKey = new Map((res.results ?? []).map((r) => [r.key, r.value_json]));
  return parseStoredFromMap(byKey);
}

export async function readCachedOAuthOidcConfig(
  db: D1Database,
  cacheKey?: unknown,
): Promise<StoredGenericOAuthConfig> {
  const key = toWeakMapKey(cacheKey) ?? toWeakMapKey(db);
  const now = Date.now();
  if (key) {
    const cached = configCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
    const existing = inFlight.get(key);
    if (existing) {
      return existing;
    }
  }

  const load = loadOAuthOidcConfigWithLegacyFallback(db);
  if (!key) {
    return load;
  }

  inFlight.set(key, load);
  try {
    const value = await load;
    if (inFlight.get(key) === load) {
      configCache.set(key, {
        value,
        expiresAt: Date.now() + OAUTH_OIDC_CONFIG_CACHE_TTL_MS,
      });
    }
    return value;
  } finally {
    if (inFlight.get(key) === load) {
      inFlight.delete(key);
    }
  }
}
