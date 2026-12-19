import { assertSafeHttpsUrl, isSafeHttpsUrl } from "../lib/url-safety.ts";
import { cancelResponseBody, fetchWithSafeRedirects, readBoundedJson } from "./http.ts";

export { assertSafeHttpsUrl, isSafeHttpsUrl };

export interface OidcDiscoveryDocument {
  readonly discoveryUrl: string;
  readonly issuer?: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly userinfoEndpoint?: string;
  readonly scopesSupported?: readonly string[];
  readonly pkceSupported?: boolean;
}

interface CacheEntry {
  readonly doc: OidcDiscoveryDocument;
  readonly expiresAt: number;
}

export const DISCOVERY_CACHE_MAX_ENTRIES = 32;
export const DISCOVERY_CACHE_TTL_MS = 10 * 60 * 1000;
export const DISCOVERY_MAX_BYTES = 128 * 1024;
const DISCOVERY_TIMEOUT_MS = 8_000;
const MAX_SCOPES_SUPPORTED = 32;

const discoveryCache = new Map<string, CacheEntry>();

export function buildOidcDiscoveryUrl(issuerUrl: string): string {
  const safeIssuer = assertSafeHttpsUrl(issuerUrl, "Issuer URL").replace(/\/+$/, "");
  if (safeIssuer.endsWith("/.well-known/openid-configuration")) {
    return safeIssuer;
  }
  return `${safeIssuer}/.well-known/openid-configuration`;
}

function pruneAndInsertCache(key: string, doc: OidcDiscoveryDocument, now: number): void {
  if (discoveryCache.has(key)) {
    discoveryCache.delete(key);
  }
  if (discoveryCache.size >= DISCOVERY_CACHE_MAX_ENTRIES) {
    for (const [entryKey, entry] of discoveryCache) {
      if (entry.expiresAt <= now) {
        discoveryCache.delete(entryKey);
      }
    }
  }
  while (discoveryCache.size >= DISCOVERY_CACHE_MAX_ENTRIES) {
    const oldestKey = discoveryCache.keys().next().value;
    if (oldestKey === undefined) break;
    discoveryCache.delete(oldestKey);
  }
  discoveryCache.set(key, { doc, expiresAt: now + DISCOVERY_CACHE_TTL_MS });
}

function parseScopesSupported(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_SCOPES_SUPPORTED) break;
  }
  return out.length > 0 ? out : undefined;
}

function parsePkceSupported(raw: unknown): boolean | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.some((item) => typeof item === "string" && item.trim() === "S256");
}

export async function discoverOidcEndpoints(
  issuerUrl: string,
  options?: { fetchImpl?: typeof fetch; now?: () => number; forceRefresh?: boolean },
): Promise<OidcDiscoveryDocument> {
  const discoveryUrl = buildOidcDiscoveryUrl(issuerUrl);
  const nowFn = options?.now ?? Date.now;
  const now = nowFn();

  if (!options?.forceRefresh) {
    const cached = discoveryCache.get(discoveryUrl);
    if (cached && cached.expiresAt > now) {
      // Promote on hit for true O(1) LRU eviction
      discoveryCache.delete(discoveryUrl);
      discoveryCache.set(discoveryUrl, cached);
      return cached.doc;
    }
    if (cached) {
      discoveryCache.delete(discoveryUrl);
    }
  }

  const { res, finalUrl } = await fetchWithSafeRedirects(
    discoveryUrl,
    {
      headers: {
        Accept: "application/json",
        "User-Agent": "OpenRin/1.0",
      },
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    },
    {
      fetchImpl: options?.fetchImpl,
      validateUrl: (url) => assertSafeHttpsUrl(url, "OIDC discovery redirect URL"),
    },
  );

  if (!res.ok) {
    await cancelResponseBody(res);
    throw new Error(`OIDC discovery failed (${res.status}) for ${finalUrl}`);
  }

  const parsed = await readBoundedJson(res, DISCOVERY_MAX_BYTES, "OIDC discovery document");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid OIDC discovery document");
  }
  const raw = parsed as Record<string, unknown>;

  const authorizationEndpoint =
    typeof raw.authorization_endpoint === "string"
      ? assertSafeHttpsUrl(raw.authorization_endpoint, "Discovered authorization_endpoint")
      : "";
  const tokenEndpoint =
    typeof raw.token_endpoint === "string"
      ? assertSafeHttpsUrl(raw.token_endpoint, "Discovered token_endpoint")
      : "";

  if (!authorizationEndpoint || !tokenEndpoint) {
    throw new Error("OIDC discovery document is missing authorization_endpoint or token_endpoint");
  }

  const userinfoEndpoint =
    typeof raw.userinfo_endpoint === "string" && raw.userinfo_endpoint.trim()
      ? assertSafeHttpsUrl(raw.userinfo_endpoint, "Discovered userinfo_endpoint")
      : undefined;

  const scopesSupported = parseScopesSupported(raw.scopes_supported);
  const pkceSupported = parsePkceSupported(raw.code_challenge_methods_supported);

  const doc: OidcDiscoveryDocument = {
    discoveryUrl: finalUrl,
    ...(typeof raw.issuer === "string" && raw.issuer.trim() ? { issuer: raw.issuer.trim() } : {}),
    authorizationEndpoint,
    tokenEndpoint,
    ...(userinfoEndpoint ? { userinfoEndpoint } : {}),
    ...(scopesSupported ? { scopesSupported } : {}),
    ...(pkceSupported !== undefined ? { pkceSupported } : {}),
  };

  pruneAndInsertCache(discoveryUrl, doc, nowFn());
  return doc;
}

export function clearOidcDiscoveryCache(): void {
  discoveryCache.clear();
}

export function getOidcDiscoveryCacheSize(): number {
  return discoveryCache.size;
}
