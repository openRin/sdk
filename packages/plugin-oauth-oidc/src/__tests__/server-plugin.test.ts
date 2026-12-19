import { describe, expect, test } from "bun:test";
import type { RinD1Database } from "@openrin/contracts";
import type { AdminSettingsSection, PreserveSecretEntry } from "@openrin/plugin-kernel/server";
import {
  type AuthServiceWithResolver,
  type DynamicOAuthProviderResolver,
  OAUTH_OIDC_SECTION_ID,
  OAUTH_OIDC_SETTING_KEY,
  type StoredGenericOAuthConfig,
} from "../lib/types.ts";
import {
  invalidateOAuthOidcConfigCache,
  oauthOidcServerPlugin,
  oauthOidcSettingsSection,
} from "../server.ts";

function createMemoryD1(initialSettings: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initialSettings));
  let reads = 0;

  const db = {
    store,
    get reads() {
      return reads;
    },
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async all<T>() {
              if (sql.includes("FROM site_settings")) {
                reads++;
                const results: T[] = [];
                for (const arg of args) {
                  const key = String(arg ?? "");
                  const value = store.get(key);
                  if (value !== undefined) {
                    results.push({ key, value_json: value } as T);
                  }
                }
                return { results };
              }
              return { results: [] as T[] };
            },
            async first<T>() {
              if (sql.includes("FROM site_settings")) {
                reads++;
                const key = String(args[0] ?? "");
                const value = store.get(key);
                if (value === undefined) return null;
                return { value_json: value } as T;
              }
              return null;
            },
          };
        },
      };
    },
  };

  return db as unknown as D1Database & { store: Map<string, string>; readonly reads: number };
}

describe("oauthOidcServerPlugin & settings section", () => {
  test("registers OAuthProviderResolver and exposes ready providers", async () => {
    const stored: StoredGenericOAuthConfig = {
      providers: [
        {
          id: "google",
          name: "Google",
          preset: "google",
          enabled: true,
          clientId: "google-cid",
          clientSecret: "google-secret",
          issuerUrl: "https://accounts.google.com",
          authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: "https://oauth2.googleapis.com/token",
          userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
          scopes: "openid email profile",
          usePkce: true,
          tokenAuthMethod: "client_secret_post",
          claimMapping: {},
          allowSignUp: true,
          defaultRole: "author",
          icon: "google",
          order: 20,
        },
        {
          id: "disabled-sso",
          name: "Disabled SSO",
          preset: "oidc",
          enabled: false,
          clientId: "cid",
          clientSecret: "sec",
          issuerUrl: "https://sso.example.com",
          authorizationUrl: "",
          tokenUrl: "",
          userinfoUrl: "",
          scopes: "openid email profile",
          usePkce: true,
          tokenAuthMethod: "client_secret_post",
          claimMapping: {},
          allowSignUp: false,
          defaultRole: "member",
          icon: "oidc",
          order: 30,
        },
      ],
    };

    const db = createMemoryD1({
      [OAUTH_OIDC_SETTING_KEY]: JSON.stringify(stored),
    });

    let registeredResolver = null as DynamicOAuthProviderResolver | null;
    let disposed = false;
    let settingsHook = null as
      | ((sections: AdminSettingsSection[]) => AdminSettingsSection[])
      | null;

    const fakeAuth = {
      registerOAuthProviderResolver(resolver: DynamicOAuthProviderResolver) {
        registeredResolver = resolver;
        return () => {
          disposed = true;
        };
      },
    } as unknown as AuthServiceWithResolver;

    const disposers: Array<() => void> = [];
    await oauthOidcServerPlugin.apply(
      {
        require(name: string) {
          if (name === "auth") return fakeAuth;
          throw new Error(`Unexpected service: ${name}`);
        },
        on(event: string, listener: (sections: AdminSettingsSection[]) => AdminSettingsSection[]) {
          if (event === "admin:settings-sections") {
            settingsHook = listener;
          }
          return () => {};
        },
        onDispose(fn: () => void) {
          disposers.push(fn);
        },
      } as never,
      {},
    );

    expect(registeredResolver).not.toBeNull();
    expect(settingsHook?.([])).toEqual([oauthOidcSettingsSection]);

    const runtimeCtx = {
      db: db as unknown as RinD1Database,
      env: { DB: db },
    };

    const defs = await registeredResolver!.listProviders(runtimeCtx);
    expect(defs).toHaveLength(2);
    expect(defs[0]!.id).toBe("google");
    expect(defs[0]!.kind).toBe("oidc");
    expect(defs[0]!.allowSignUp).toBe(true);
    expect(defs[0]!.defaultRole).toBe("author");
    expect(await defs[0]!.isEnabled(runtimeCtx)).toBe(true);
    const googleInstance = await defs[0]!.createProvider(runtimeCtx);
    expect(googleInstance?.id).toBe("google");
    expect(googleInstance?.usePkce).toBe(true);

    expect(await defs[1]!.isEnabled(runtimeCtx)).toBe(false);
    expect(await defs[1]!.createProvider(runtimeCtx)).toBeNull();

    const fetched = await registeredResolver!.getProvider("GOOGLE", runtimeCtx);
    expect(fetched?.id).toBe("google");
    expect(await registeredResolver!.getProvider("unknown", runtimeCtx)).toBeUndefined();

    // Cached reads do not hit D1 repeatedly until invalidated
    expect(db.reads).toBe(1);
    invalidateOAuthOidcConfigCache(db);
    await registeredResolver!.listProviders(runtimeCtx);
    expect(db.reads).toBe(2);

    for (const dispose of disposers) dispose();
    expect(disposed).toBe(true);
  });

  test("settings section masks secrets on read, preserves secrets on write, and rejects invalid payloads", async () => {
    const initial: StoredGenericOAuthConfig = {
      providers: [
        {
          id: "gitlab",
          name: "GitLab",
          preset: "gitlab",
          enabled: true,
          clientId: "gl-id",
          clientSecret: "gl-existing-secret",
          issuerUrl: "https://gitlab.com",
          authorizationUrl: "https://gitlab.com/oauth/authorize",
          tokenUrl: "https://gitlab.com/oauth/token",
          userinfoUrl: "https://gitlab.com/oauth/userinfo",
          scopes: "openid email profile",
          usePkce: true,
          tokenAuthMethod: "client_secret_post",
          claimMapping: {},
          allowSignUp: false,
          defaultRole: "member",
          icon: "gitlab",
          order: 20,
        },
      ],
    };

    const db = createMemoryD1({
      [OAUTH_OIDC_SETTING_KEY]: JSON.stringify(initial),
    });

    const byKey = new Map([[OAUTH_OIDC_SETTING_KEY, JSON.stringify(initial)]]);
    const readResult = oauthOidcSettingsSection.read({ byKey, env: { DB: db } }) as {
      providers: Array<{ id: string; clientSecret: string; hasClientSecret: boolean }>;
    };
    expect(oauthOidcSettingsSection.id).toBe(OAUTH_OIDC_SECTION_ID);
    expect(readResult.providers).toHaveLength(1);
    expect(readResult.providers[0]!.clientSecret).toBe("");
    expect(readResult.providers[0]!.hasClientSecret).toBe(true);

    const updates: Array<{ key: string; value: unknown; isPublic: boolean }> = [];
    const preserveSecrets: PreserveSecretEntry[] = [];
    await oauthOidcSettingsSection.write({
      input: {
        providers: [
          {
            ...readResult.providers[0]!,
            name: "Company GitLab",
            clientSecret: "",
          },
        ],
      },
      env: { DB: db },
      reqUrl: "https://blog.example.com/api/v1/admin/settings",
      updates,
      preserveSecrets,
    });

    expect(updates).toHaveLength(1);
    expect(updates[0]!.key).toBe(OAUTH_OIDC_SETTING_KEY);
    expect(updates[0]!.isPublic).toBe(false);
    const saved = updates[0]!.value as StoredGenericOAuthConfig;
    expect(saved.providers[0]!.name).toBe("Company GitLab");
    expect(saved.providers[0]!.clientSecret).toBe("gl-existing-secret");

    await expect(
      oauthOidcSettingsSection.write({
        input: {
          providers: [{ ...readResult.providers[0]!, id: "login" }],
        },
        env: { DB: db },
        reqUrl: "https://blog.example.com/api/v1/admin/settings",
        updates: [],
        preserveSecrets: [],
      }),
    ).rejects.toThrow(/reserved/i);

    // afterWrite invalidates both env.DB and session db keys AND clears OIDC discovery cache
    const sessionWrapper = { prepare: db.prepare.bind(db) } as unknown as D1Database;
    const { readCachedOAuthOidcConfig } = await import("../server/cache.ts");
    const { discoverOidcEndpoints, getOidcDiscoveryCacheSize } = await import(
      "../provider/discovery.ts"
    );

    const beforeReads = db.reads;
    await readCachedOAuthOidcConfig(sessionWrapper, db);
    await readCachedOAuthOidcConfig(sessionWrapper, db);
    expect(db.reads).toBe(beforeReads + 1);

    await discoverOidcEndpoints("https://afterwrite.example.com", {
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            authorization_endpoint: "https://afterwrite.example.com/auth",
            token_endpoint: "https://afterwrite.example.com/token",
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    expect(getOidcDiscoveryCacheSize()).toBeGreaterThan(0);

    await oauthOidcSettingsSection.afterWrite?.({ env: { DB: db }, db: sessionWrapper });
    expect(getOidcDiscoveryCacheSize()).toBe(0);

    await readCachedOAuthOidcConfig(sessionWrapper, db);
    expect(db.reads).toBe(beforeReads + 2);
  });

  test("auto-migrates legacy oauth.github setting on read/runtime and preserves secret on first save", async () => {
    const legacyPayload = JSON.stringify({
      enabled: true,
      clientId: "legacy-gh-id",
      clientSecret: "legacy-gh-secret",
    });
    const db = createMemoryD1({
      "oauth.github": legacyPayload,
    });

    const { readCachedOAuthOidcConfig } = await import("../server/cache.ts");
    const migrated = await readCachedOAuthOidcConfig(db);
    expect(migrated.providers).toHaveLength(1);
    expect(migrated.providers[0]).toMatchObject({
      id: "github",
      preset: "github",
      enabled: true,
      clientId: "legacy-gh-id",
      clientSecret: "legacy-gh-secret",
      usePkce: false,
      icon: "github",
    });

    // Admin read masks legacy secret
    const readMigrated = oauthOidcSettingsSection.read({
      byKey: new Map([["oauth.github", legacyPayload]]),
      env: { DB: db },
    }) as { providers: Array<{ id: string; clientSecret: string; hasClientSecret: boolean }> };
    expect(readMigrated.providers).toHaveLength(1);
    expect(readMigrated.providers[0]).toMatchObject({
      id: "github",
      clientSecret: "",
      hasClientSecret: true,
    });

    // First save preserves legacy clientSecret when left blank
    const updates: Array<{ key: string; value: unknown; isPublic: boolean }> = [];
    await oauthOidcSettingsSection.write({
      input: {
        providers: [
          {
            ...readMigrated.providers[0]!,
            name: "GitHub Enterprise",
            clientSecret: "",
          },
        ],
      },
      env: { DB: db },
      reqUrl: "https://blog.example.com/api/v1/admin/settings",
      updates,
      preserveSecrets: [],
    });
    expect(updates).toHaveLength(1);
    const saved = updates[0]!.value as StoredGenericOAuthConfig;
    expect(saved.providers[0]?.clientSecret).toBe("legacy-gh-secret");
    expect(saved.providers[0]?.name).toBe("GitHub Enterprise");

    // Once oauth.oidc.providers exists (even empty), legacy oauth.github is NOT resurrected
    db.store.set(OAUTH_OIDC_SETTING_KEY, JSON.stringify({ providers: [] }));
    await oauthOidcSettingsSection.afterWrite?.({ env: { DB: db }, db });
    const afterEmpty = await readCachedOAuthOidcConfig(db);
    expect(afterEmpty.providers).toEqual([]);
    const readAfterEmpty = oauthOidcSettingsSection.read({
      byKey: new Map([
        ["oauth.github", legacyPayload],
        [OAUTH_OIDC_SETTING_KEY, JSON.stringify({ providers: [] })],
      ]),
      env: { DB: db },
    }) as { providers: unknown[] };
    expect(readAfterEmpty.providers).toEqual([]);
  });

  test("write with prevByKey preserves oauth.oidc.providers and legacy oauth.github secrets with 0 D1 reads", async () => {
    const db = createMemoryD1();
    const oidcPayload = JSON.stringify({
      providers: [
        {
          id: "acme",
          name: "Acme SSO",
          preset: "oidc",
          enabled: true,
          clientId: "acme-id",
          clientSecret: "acme-secret-keep",
          issuerUrl: "https://idp.example.com",
          authorizationUrl: "",
          tokenUrl: "",
          userinfoUrl: "",
          scopes: "openid profile email",
          usePkce: true,
          tokenAuthMethod: "client_secret_post",
          claimMapping: {},
          allowSignUp: false,
          defaultRole: "member",
          icon: "shield",
          order: 10,
        },
      ],
    });
    const oidcUpdates: Array<{ key: string; value: unknown; isPublic: boolean }> = [];
    await oauthOidcSettingsSection.write({
      input: {
        providers: [
          {
            id: "acme",
            name: "Acme Updated",
            preset: "oidc",
            enabled: true,
            clientId: "acme-id",
            clientSecret: "",
            issuerUrl: "https://idp.example.com",
          },
        ],
      },
      env: { DB: db },
      reqUrl: "https://blog.example.com/api/v1/admin/settings",
      updates: oidcUpdates,
      preserveSecrets: [],
      prevByKey: new Map([[OAUTH_OIDC_SETTING_KEY, oidcPayload]]),
    });
    expect(db.reads).toBe(0);
    expect(oidcUpdates).toHaveLength(1);
    expect((oidcUpdates[0]!.value as StoredGenericOAuthConfig).providers[0]?.clientSecret).toBe(
      "acme-secret-keep",
    );

    const legacyUpdates: Array<{ key: string; value: unknown; isPublic: boolean }> = [];
    await oauthOidcSettingsSection.write({
      input: {
        providers: [
          {
            id: "github",
            name: "GitHub",
            preset: "github",
            enabled: true,
            clientId: "legacy-id",
            clientSecret: "",
            authorizationUrl: "https://github.com/login/oauth/authorize",
            tokenUrl: "https://github.com/login/oauth/access_token",
            userinfoUrl: "https://api.github.com/user",
          },
        ],
      },
      env: { DB: db },
      reqUrl: "https://blog.example.com/api/v1/admin/settings",
      updates: legacyUpdates,
      preserveSecrets: [],
      prevByKey: new Map([
        [
          "oauth.github",
          JSON.stringify({
            enabled: true,
            clientId: "legacy-id",
            clientSecret: "legacy-secret-keep",
          }),
        ],
      ]),
    });
    expect(db.reads).toBe(0);
    expect(legacyUpdates).toHaveLength(1);
    expect((legacyUpdates[0]!.value as StoredGenericOAuthConfig).providers[0]?.clientSecret).toBe(
      "legacy-secret-keep",
    );
  });
});
