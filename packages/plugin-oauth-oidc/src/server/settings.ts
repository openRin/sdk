import { SETTING_KEYS } from "@openrin/core";
import type { AdminSettingsSection } from "@openrin/plugin-kernel/server";
import { AppError } from "@openrin/server/errors";
import { migrateLegacyGitHubConfig } from "../lib/legacy-github.ts";
import {
  DEFAULT_OAUTH_OIDC_CONFIG,
  normalizeAndMergeProvidersInput,
  normalizeStoredConfig,
  toAdminProvider,
} from "../lib/normalize.ts";
import {
  OAUTH_OIDC_SECTION_ID,
  OAUTH_OIDC_SETTING_KEY,
  type StoredGenericOAuthConfig,
} from "../lib/types.ts";
import { clearOidcDiscoveryCache } from "../provider/discovery.ts";
import { invalidateOAuthOidcConfigCache, loadOAuthOidcConfigWithLegacyFallback } from "./cache.ts";

function parseStoredFromMap(byKey: ReadonlyMap<string, string>): StoredGenericOAuthConfig {
  const rawPrimary = byKey.get(OAUTH_OIDC_SETTING_KEY);
  if (rawPrimary !== undefined) {
    try {
      return normalizeStoredConfig(JSON.parse(rawPrimary));
    } catch {
      return DEFAULT_OAUTH_OIDC_CONFIG;
    }
  }

  const rawLegacy = byKey.get(SETTING_KEYS.OAUTH_GITHUB);
  if (rawLegacy !== undefined) {
    try {
      return migrateLegacyGitHubConfig(JSON.parse(rawLegacy)) ?? DEFAULT_OAUTH_OIDC_CONFIG;
    } catch {
      return DEFAULT_OAUTH_OIDC_CONFIG;
    }
  }

  return DEFAULT_OAUTH_OIDC_CONFIG;
}

function resolveD1(env: Record<string, unknown>, explicitDb?: unknown): D1Database | undefined {
  const candidate = explicitDb ?? env.DB;
  if (
    candidate &&
    typeof candidate === "object" &&
    typeof (candidate as { prepare?: unknown }).prepare === "function"
  ) {
    return candidate as D1Database;
  }
  return undefined;
}

export const oauthOidcSettingsSection: AdminSettingsSection = {
  id: OAUTH_OIDC_SECTION_ID,
  read({ byKey }) {
    const stored = parseStoredFromMap(byKey);
    return {
      providers: stored.providers.map(toAdminProvider),
    };
  },
  async write({ input, env, updates, prevByKey }) {
    if (!Object.hasOwn(input, "providers")) {
      return;
    }

    const existing = prevByKey
      ? parseStoredFromMap(prevByKey)
      : (() => {
          const db = resolveD1(env);
          return db ? loadOAuthOidcConfigWithLegacyFallback(db) : DEFAULT_OAUTH_OIDC_CONFIG;
        })();
    const resolvedExisting = await existing;

    let nextProviders: StoredGenericOAuthConfig["providers"];
    try {
      nextProviders = normalizeAndMergeProvidersInput(input.providers, resolvedExisting.providers);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Invalid OAuth2 / OIDC configuration";
      throw AppError.raw("VALIDATION_ERROR", 400, message);
    }

    updates.push({
      key: OAUTH_OIDC_SETTING_KEY,
      value: { providers: nextProviders } satisfies StoredGenericOAuthConfig,
      isPublic: false,
    });
  },
  afterWrite({ env, db }) {
    invalidateOAuthOidcConfigCache(env.DB);
    invalidateOAuthOidcConfigCache(db);
    clearOidcDiscoveryCache();
  },
};
