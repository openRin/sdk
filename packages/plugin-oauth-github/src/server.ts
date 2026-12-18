import { readSetting, SETTING_KEYS } from "@openrin/core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { GitHubOAuthProvider } from "./provider/github.ts";
import {
  getCachedGitHubOAuthConfig,
  invalidateOAuthConfigCache,
  type StoredGitHubOAuthConfig,
  setCachedGitHubOAuthConfig,
} from "./server/oauth-cache.ts";
import { DEFAULT_OAUTH_GITHUB, oauthSettingsSection } from "./server/settings.ts";

export { invalidateOAuthConfigCache, type StoredGitHubOAuthConfig };

const OAUTH_CONFIG_CACHE_TTL_MS = 30_000;

async function readCachedGitHubOAuthConfig(
  db: D1Database,
  cacheKey?: D1Database,
): Promise<StoredGitHubOAuthConfig> {
  const now = Date.now();
  if (cacheKey) {
    const cached = getCachedGitHubOAuthConfig(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
  }
  const value = await readSetting<StoredGitHubOAuthConfig>(
    db,
    SETTING_KEYS.OAUTH_GITHUB,
    DEFAULT_OAUTH_GITHUB,
  );
  if (cacheKey) {
    setCachedGitHubOAuthConfig(cacheKey, { value, expiresAt: now + OAUTH_CONFIG_CACHE_TTL_MS });
  }
  return value;
}

export const oauthGithubServerPlugin = defineServerPlugin({
  id: "oauth-github",
  name: "GitHub OAuth",
  description: "GitHub OAuth sign-in and account linking",
  defaultEnabled: true,
  inject: { required: ["auth"] },
  apply(ctx) {
    const auth = ctx.require("auth");
    ctx.onDispose(
      auth.registerOAuthProvider({
        id: "github",
        name: "GitHub",
        icon: "github",
        order: 10,
        async isEnabled({ db, env }) {
          const cfg = await readCachedGitHubOAuthConfig(
            db as unknown as D1Database,
            (env as { DB?: D1Database }).DB,
          );
          return Boolean(cfg.enabled && cfg.clientId && cfg.clientSecret);
        },
        async createProvider({ db, env }) {
          const cfg = await readCachedGitHubOAuthConfig(
            db as unknown as D1Database,
            (env as { DB?: D1Database }).DB,
          );
          if (!cfg.enabled || !cfg.clientId || !cfg.clientSecret) {
            return null;
          }
          return new GitHubOAuthProvider(cfg.clientId, cfg.clientSecret);
        },
      }),
    );
    ctx.on("admin:settings-sections", (sections) => [...sections, oauthSettingsSection]);
  },
});

export default oauthGithubServerPlugin;
