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

function toWeakMapKey(candidate: unknown): object | null {
  return candidate !== null && typeof candidate === "object" ? candidate : null;
}

export function invalidateOAuthOidcConfigCache(db?: unknown): void {
  const key = toWeakMapKey(db);
  if (key) {
    configCache.delete(key);
  }
}

export async function loadOAuthOidcConfigWithLegacyFallback(
  db: D1Database,
): Promise<StoredGenericOAuthConfig> {
  const stmt = db
    .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
    .bind(OAUTH_OIDC_SETTING_KEY, SETTING_KEYS.OAUTH_GITHUB);

  let rows: Array<{ key: string; value_json: string }> = [];
  if (typeof stmt.all === "function") {
    const res = await stmt.all<{ key: string; value_json: string }>();
    rows = res.results ?? [];
  } else {
    // Fallback for minimal single-row test stubs implementing only .first()
    const primary = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(OAUTH_OIDC_SETTING_KEY)
      .first<{ value_json: string }>();
    if (primary) {
      rows.push({ key: OAUTH_OIDC_SETTING_KEY, value_json: primary.value_json });
    } else {
      const legacy = await db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.OAUTH_GITHUB)
        .first<{ value_json: string }>();
      if (legacy) {
        rows.push({ key: SETTING_KEYS.OAUTH_GITHUB, value_json: legacy.value_json });
      }
    }
  }

  const byKey = new Map(rows.map((r) => [r.key, r.value_json]));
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
  }

  const value = await loadOAuthOidcConfigWithLegacyFallback(db);
  if (key) {
    configCache.set(key, {
      value,
      expiresAt: now + OAUTH_OIDC_CONFIG_CACHE_TTL_MS,
    });
  }
  return value;
}
