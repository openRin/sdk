import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import type { AuthMethodsResponse } from "@openrin/contracts";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import {
  defineServerPlugin,
  type OAuthPkceChallenge,
  type OAuthProviderDefinition,
} from "@openrin/plugin-kernel/server";
import { type CreateApiAppOptions, createApiApp } from "@openrin/server";
import { SESSION_COOKIE_NAME } from "@openrin/server/auth";
import { Gitlab, Globe, KeyRound, LayoutGrid, LogIn, MessageCircle, Shield } from "lucide-vue-next";
import { resolveAuthMethodIcon } from "../admin/auth-helpers.ts";
import { authServerPlugin } from "../server.ts";

function createTestD1() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  const makeStmt = (sql: string) => {
    let vals: unknown[] = [];
    const stmt = {
      bind(...v: unknown[]) {
        vals = v;
        return stmt;
      },
      async first<T = unknown>() {
        return (sqlite.prepare(sql).all(...(vals as []))[0] as T | undefined) ?? null;
      },
      async all<T = Record<string, unknown>>() {
        const trimmed = sql.trimStart().toUpperCase();
        const isDml = /^(INSERT|UPDATE|DELETE|REPLACE|WITH)\b/.test(trimmed);
        if (isDml && !/\bRETURNING\b/i.test(sql)) {
          const info = sqlite.prepare(sql).run(...(vals as []));
          return {
            results: [] as T[],
            success: true,
            meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) },
          };
        }
        return {
          results: sqlite.prepare(sql).all(...(vals as [])) as T[],
          success: true,
          meta: { changes: 0, last_row_id: 0 },
        };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...(vals as []));
        return { results: [], success: true, meta: { changes: info.changes } };
      },
    };
    return stmt;
  };
  const d1 = {
    prepare: makeStmt,
    async batch(stmts: Array<{ all: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
    async exec(query: string) {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    withSession() {
      return {
        prepare: makeStmt,
        batch: d1.batch,
        getBookmark: () => "bm-test",
      };
    },
  };
  return { sqlite, d1: d1 as unknown as D1Database };
}

function createAuthApp(extraPlugins: NonNullable<CreateApiAppOptions["plugins"]> = []) {
  return createApiApp({
    plugins: [
      {
        id: "auth",
        defaultEnabled: true,
        manifest: {
          id: "auth",
          name: "Auth",
          description: "",
          defaultEnabled: true,
          slots: [],
          locked: true,
        },
        load: () => authServerPlugin,
      },
      ...extraPlugins,
    ],
  });
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Buffer.from(digest).toString("base64url");
}

function parseCookieMap(res: Response): Map<string, string> {
  const map = new Map<string, string>();
  for (const raw of res.headers.getSetCookie()) {
    const pair = raw.split(";")[0] ?? "";
    const eq = pair.indexOf("=");
    if (eq > 0) {
      map.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  return map;
}

describe("dynamic OAuth2/OIDC provider resolver & PKCE S256", () => {
  test("lists dynamic providers in /methods and /oauth/providers with static precedence", async () => {
    const { d1 } = createTestD1();
    const dynamicProviders: OAuthProviderDefinition[] = [
      {
        id: "google",
        name: "Google Workspace",
        kind: "oidc",
        icon: "google",
        order: 20,
        isEnabled: () => true,
        createProvider: () => null,
      },
      {
        id: "disabled-idp",
        name: "Disabled IdP",
        kind: "oidc",
        order: 25,
        isEnabled: () => false,
        createProvider: () => null,
      },
      {
        id: "github",
        name: "Dynamic GitHub Shadow",
        kind: "oauth",
        order: 1,
        isEnabled: () => true,
        createProvider: () => null,
      },
    ];

    const dynamicPlugin = defineServerPlugin({
      id: "oidc-dynamic-test",
      inject: ["auth"],
      apply(ctx) {
        const auth = ctx.require("auth");
        ctx.onDispose(
          auth.registerOAuthProvider({
            id: "github",
            name: "GitHub Static",
            icon: "github",
            order: 10,
            isEnabled: () => true,
            createProvider: () => null,
          }),
        );
        ctx.onDispose(
          auth.registerOAuthProviderResolver({
            id: "oidc-store",
            listProviders: async () => dynamicProviders,
            getProvider: async (id) => dynamicProviders.find((p) => p.id === id),
          }),
        );
      },
    });

    const app = createAuthApp([
      {
        id: "oidc-dynamic-test",
        defaultEnabled: true,
        manifest: {
          id: "oidc-dynamic-test",
          name: "Dynamic OIDC",
          description: "",
          defaultEnabled: true,
          slots: [],
        },
        load: () => dynamicPlugin,
      },
    ]);
    const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

    const methodsRes = await app.fetch(
      new Request("https://blog.example/v1/auth/methods"),
      env as never,
    );
    expect(methodsRes.status).toBe(200);
    const methodsJson = (await methodsRes.json()) as AuthMethodsResponse;
    expect(methodsJson.methods).toEqual([
      {
        id: "github",
        kind: "oauth",
        label: "GitHub Static",
        icon: "github",
        order: 10,
        startUrl: "/api/v1/auth/oauth/github",
        linkUrl: "/api/v1/auth/oauth/github?intent=link",
        supportsLink: true,
      },
      {
        id: "google",
        kind: "oidc",
        label: "Google Workspace",
        icon: "google",
        order: 20,
        startUrl: "/api/v1/auth/oauth/google",
        linkUrl: "/api/v1/auth/oauth/google?intent=link",
        supportsLink: true,
      },
    ]);

    const providersRes = await app.fetch(
      new Request("https://blog.example/v1/auth/oauth/providers"),
      env as never,
    );
    expect(providersRes.status).toBe(200);
    const providersJson = (await providersRes.json()) as {
      providers: Array<{ id: string; name: string }>;
    };
    expect(providersJson.providers).toEqual([
      { id: "github", name: "GitHub Static" },
      { id: "google", name: "Google Workspace" },
    ]);
  });

  test("executes dynamic OIDC login with async getAuthorizationUrl and PKCE S256", async () => {
    const { d1 } = createTestD1();
    let capturedPkce: OAuthPkceChallenge | undefined;
    let capturedVerifier: string | undefined;

    const pkcePlugin = defineServerPlugin({
      id: "oidc-pkce-test",
      inject: ["auth"],
      apply(ctx) {
        const auth = ctx.require("auth");
        const def: OAuthProviderDefinition = {
          id: "keycloak",
          name: "Keycloak",
          kind: "oidc",
          icon: "oidc",
          isEnabled: () => true,
          createProvider: () => ({
            id: "keycloak",
            usePkce: true,
            async getAuthorizationUrl(redirectUri, state, pkce) {
              capturedPkce = pkce;
              const params = new URLSearchParams({
                redirect_uri: redirectUri,
                state,
                code_challenge: pkce?.codeChallenge ?? "",
                code_challenge_method: pkce?.codeChallengeMethod ?? "",
              });
              return `https://idp.example/realms/main/auth?${params.toString()}`;
            },
            async exchangeCodeForProfile(_code, _redirectUri, options) {
              capturedVerifier = options?.codeVerifier;
              return {
                providerUserId: "kc-99",
                username: "kcuser",
                displayName: "KC User",
                email: "kc@example.com",
                avatarUrl: null,
                accessToken: "kc-access-token",
              };
            },
          }),
        };
        ctx.onDispose(
          auth.registerOAuthProviderResolver({
            id: "keycloak-resolver",
            listProviders: () => [def],
            getProvider: (id) => (id === "keycloak" ? def : undefined),
          }),
        );
      },
    });

    const app = createAuthApp([
      {
        id: "oidc-pkce-test",
        defaultEnabled: true,
        manifest: {
          id: "oidc-pkce-test",
          name: "Keycloak OIDC",
          description: "",
          defaultEnabled: true,
          slots: [],
        },
        load: () => pkcePlugin,
      },
    ]);
    const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

    // 1. Start OAuth flow -> sets rin_oauth_pkce HttpOnly cookie & S256 challenge
    const startRes = await app.fetch(
      new Request("https://blog.example/v1/auth/oauth/keycloak?redirect=/admin/"),
      env as never,
    );
    expect(startRes.status).toBe(302);

    const setCookies = startRes.headers.getSetCookie();
    const pkceCookieRaw = setCookies.find((c) => c.startsWith("rin_oauth_pkce="));
    expect(pkceCookieRaw).toBeDefined();
    expect(pkceCookieRaw).toContain("HttpOnly");
    expect(pkceCookieRaw).toContain("Secure");
    expect(pkceCookieRaw).toContain("SameSite=Lax");

    const cookies = parseCookieMap(startRes);
    const verifier = cookies.get("rin_oauth_pkce")!;
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(64);
    expect(capturedPkce?.codeChallengeMethod).toBe("S256");
    expect(capturedPkce?.codeChallenge).toBe(await sha256Base64Url(verifier));

    const authUrl = new URL(startRes.headers.get("location")!);
    const state = authUrl.searchParams.get("state")!;
    expect(authUrl.searchParams.get("code_challenge")).toBe(capturedPkce!.codeChallenge);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");

    // 2. Callback WITHOUT rin_oauth_pkce cookie fails with 400 oauth.invalidState
    const missingPkceCookies = `rin_oauth_state=${cookies.get("rin_oauth_state")}; rin_oauth_redirect=${cookies.get("rin_oauth_redirect")}`;
    const rejectedRes = await app.fetch(
      new Request(
        `https://blog.example/v1/auth/oauth/keycloak/callback?code=auth-code&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: missingPkceCookies } },
      ),
      env as never,
    );
    expect(rejectedRes.status).toBe(400);
    const rejectedClear = rejectedRes.headers
      .getSetCookie()
      .find((c) => c.startsWith("rin_oauth_pkce="));
    expect(rejectedClear).toContain("Max-Age=0");

    // 3. Callback WITH rin_oauth_pkce succeeds, passes codeVerifier, clears cookie, issues session
    const fullCookieHeader = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    const cbRes = await app.fetch(
      new Request(
        `https://blog.example/v1/auth/oauth/keycloak/callback?code=auth-code&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: fullCookieHeader } },
      ),
      env as never,
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("https://blog.example/admin/");
    expect(capturedVerifier).toBe(verifier);

    const cbCookies = cbRes.headers.getSetCookie();
    expect(cbCookies.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))).toBe(true);
    const clearedPkce = cbCookies.find((c) => c.startsWith("rin_oauth_pkce="));
    expect(clearedPkce).toContain("Max-Age=0");
  });

  test("rejects cross-provider OAuth state replay (mix-up attack) with 400", async () => {
    const { d1 } = createTestD1();
    let victimExchangeCalled = false;

    const mixupPlugin = defineServerPlugin({
      id: "oidc-mixup-test",
      inject: ["auth"],
      apply(ctx) {
        const auth = ctx.require("auth");
        const makeDef = (id: string, onExchange: () => void): OAuthProviderDefinition => ({
          id,
          name: id,
          kind: "oidc",
          isEnabled: () => true,
          createProvider: () => ({
            id,
            getAuthorizationUrl: (redirectUri, state) =>
              `https://${id}.example/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
            async exchangeCodeForProfile() {
              onExchange();
              return {
                providerUserId: `${id}-1`,
                username: `${id}_user`,
                displayName: `${id} User`,
                email: `${id}@example.com`,
                avatarUrl: null,
                accessToken: "token",
              };
            },
          }),
        });

        ctx.onDispose(auth.registerOAuthProvider(makeDef("provider-a", () => {})));
        ctx.onDispose(
          auth.registerOAuthProvider(
            makeDef("provider-b", () => {
              victimExchangeCalled = true;
            }),
          ),
        );
      },
    });

    const app = createAuthApp([
      {
        id: "oidc-mixup-test",
        defaultEnabled: true,
        manifest: {
          id: "oidc-mixup-test",
          name: "Mix-up Test",
          description: "",
          defaultEnabled: true,
          slots: [],
        },
        load: () => mixupPlugin,
      },
    ]);
    const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

    // Start flow on provider-a -> cookie binds provider-a:<state>
    const startRes = await app.fetch(
      new Request("https://blog.example/v1/auth/oauth/provider-a"),
      env as never,
    );
    expect(startRes.status).toBe(302);
    const cookies = parseCookieMap(startRes);
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;
    expect(decodeURIComponent(cookies.get("rin_oauth_state")!)).toBe(`provider-a:${state}`);

    // Replay provider-a state cookie against provider-b callback -> 400 oauth.invalidState
    const cookieHeader = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    const replayRes = await app.fetch(
      new Request(
        `https://blog.example/v1/auth/oauth/provider-b/callback?code=evil-code&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: cookieHeader } },
      ),
      env as never,
    );
    expect(replayRes.status).toBe(400);
    expect(victimExchangeCalled).toBe(false);
    const replayBody = (await replayRes.json()) as { error?: { code?: string; message?: string } };
    expect(replayBody.error?.code).toBe("BAD_REQUEST");

    // Legacy unbound state cookie (without provider prefix) is also rejected
    const legacyRes = await app.fetch(
      new Request(
        `https://blog.example/v1/auth/oauth/provider-b/callback?code=evil-code&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: `rin_oauth_state=${encodeURIComponent(state)}` } },
      ),
      env as never,
    );
    expect(legacyRes.status).toBe(400);
    expect(victimExchangeCalled).toBe(false);
  });

  test("isolates failing dynamic resolvers so static login methods and healthy providers keep working", async () => {
    const { d1 } = createTestD1();
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});

    try {
      const resiliencePlugin = defineServerPlugin({
        id: "oidc-resilience-test",
        inject: ["auth"],
        apply(ctx) {
          const auth = ctx.require("auth");
          ctx.onDispose(
            auth.registerOAuthProvider({
              id: "github",
              name: "GitHub",
              icon: "github",
              order: 10,
              isEnabled: () => true,
              createProvider: () => ({
                id: "github",
                getAuthorizationUrl: (redirectUri, state) =>
                  `https://github.com/login/oauth/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
                exchangeCodeForProfile: async () => ({
                  providerUserId: "gh-1",
                  username: "octocat",
                  displayName: "Octocat",
                  email: "octo@example.com",
                  avatarUrl: null,
                  accessToken: "gh-token",
                }),
              }),
            }),
          );
          ctx.onDispose(
            auth.registerOAuthProviderResolver({
              id: "broken-async-resolver",
              listProviders: async () => {
                throw new Error("upstream discovery timeout");
              },
              getProvider: async () => {
                throw new Error("upstream lookup timeout");
              },
            }),
          );
          ctx.onDispose(
            auth.registerOAuthProviderResolver({
              id: "healthy-dynamic-resolver",
              listProviders: () => [
                {
                  id: "google",
                  name: "Google",
                  kind: "oidc",
                  order: 20,
                  isEnabled: () => true,
                  createProvider: () => ({
                    id: "google",
                    getAuthorizationUrl: (redirectUri, state) =>
                      `https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
                    exchangeCodeForProfile: async () => ({
                      providerUserId: "g-1",
                      username: "guser",
                      displayName: "G User",
                      email: "g@example.com",
                      avatarUrl: null,
                      accessToken: "g-token",
                    }),
                  }),
                },
              ],
              getProvider: (id) =>
                id === "google"
                  ? {
                      id: "google",
                      name: "Google",
                      kind: "oidc",
                      order: 20,
                      isEnabled: () => true,
                      createProvider: () => ({
                        id: "google",
                        getAuthorizationUrl: (redirectUri, state) =>
                          `https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
                        exchangeCodeForProfile: async () => ({
                          providerUserId: "g-1",
                          username: "guser",
                          displayName: "G User",
                          email: "g@example.com",
                          avatarUrl: null,
                          accessToken: "g-token",
                        }),
                      }),
                    }
                  : undefined,
            }),
          );
        },
      });

      const app = createAuthApp([
        {
          id: "oidc-resilience-test",
          defaultEnabled: true,
          manifest: {
            id: "oidc-resilience-test",
            name: "Resilience Test",
            description: "",
            defaultEnabled: true,
            slots: [],
          },
          load: () => resiliencePlugin,
        },
      ]);
      const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

      const methodsRes = await app.fetch(
        new Request("https://blog.example/v1/auth/methods"),
        env as never,
      );
      expect(methodsRes.status).toBe(200);
      const methodsJson = (await methodsRes.json()) as AuthMethodsResponse;
      expect(methodsJson.passwordEnabled).toBe(true);
      expect(methodsJson.methods.map((m) => m.id)).toEqual(["github", "google"]);

      const providersRes = await app.fetch(
        new Request("https://blog.example/v1/auth/oauth/providers"),
        env as never,
      );
      expect(providersRes.status).toBe(200);
      const providersJson = (await providersRes.json()) as {
        providers: Array<{ id: string; name: string }>;
      };
      expect(providersJson.providers).toEqual([
        { id: "github", name: "GitHub" },
        { id: "google", name: "Google" },
      ]);

      // Dynamic provider lookup also survives a failing sibling resolver
      const googleStartRes = await app.fetch(
        new Request("https://blog.example/v1/auth/oauth/google"),
        env as never,
      );
      expect(googleStartRes.status).toBe(302);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("does not forward stale rin_oauth_pkce cookie to non-PKCE provider and reports consent cancel clearly", async () => {
    const { d1 } = createTestD1();
    let capturedOptions: { codeVerifier?: string } | undefined = { codeVerifier: "sentinel" };

    const nonPkcePlugin = defineServerPlugin({
      id: "oidc-non-pkce-test",
      inject: ["auth"],
      apply(ctx) {
        const auth = ctx.require("auth");
        ctx.onDispose(
          auth.registerOAuthProvider({
            id: "github",
            name: "GitHub",
            isEnabled: () => true,
            createProvider: () => ({
              id: "github",
              usePkce: false,
              getAuthorizationUrl: (redirectUri, state) =>
                `https://github.com/login/oauth/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
              async exchangeCodeForProfile(_code, _redirectUri, options) {
                capturedOptions = options;
                return {
                  providerUserId: "gh-77",
                  username: "nonpkce",
                  displayName: "Non PKCE",
                  email: "nonpkce@example.com",
                  avatarUrl: null,
                  accessToken: "gh-access",
                };
              },
            }),
          }),
        );
      },
    });

    const app = createAuthApp([
      {
        id: "oidc-non-pkce-test",
        defaultEnabled: true,
        manifest: {
          id: "oidc-non-pkce-test",
          name: "Non-PKCE Test",
          description: "",
          defaultEnabled: true,
          slots: [],
        },
        load: () => nonPkcePlugin,
      },
    ]);
    const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

    // 1. Stale rin_oauth_pkce cookie is NOT forwarded to non-PKCE provider
    const startRes = await app.fetch(
      new Request("https://blog.example/v1/auth/oauth/github?redirect=/dashboard"),
      env as never,
    );
    expect(startRes.status).toBe(302);
    const cookies = parseCookieMap(startRes);
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;
    const cookieWithStalePkce = `rin_oauth_state=${cookies.get("rin_oauth_state")}; rin_oauth_redirect=${cookies.get("rin_oauth_redirect")}; rin_oauth_pkce=stale-verifier-from-other-flow`;

    const cbRes = await app.fetch(
      new Request(
        `https://blog.example/v1/auth/oauth/github/callback?code=gh-code&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: cookieWithStalePkce } },
      ),
      env as never,
    );
    expect(cbRes.status).toBe(302);
    expect(capturedOptions).toBeUndefined();
    const clearedPkce = cbRes.headers.getSetCookie().find((c) => c.startsWith("rin_oauth_pkce="));
    expect(clearedPkce).toContain("Max-Age=0");

    // 2. Consent cancellation (?error=access_denied) after valid state returns clear diagnostic
    const cancelStart = await app.fetch(
      new Request("https://blog.example/v1/auth/oauth/github"),
      env as never,
    );
    const cancelCookies = parseCookieMap(cancelStart);
    const cancelState = new URL(cancelStart.headers.get("location")!).searchParams.get("state")!;
    const cancelRes = await app.fetch(
      new Request(
        `https://blog.example/v1/auth/oauth/github/callback?error=access_denied&error_description=User+cancelled&state=${encodeURIComponent(cancelState)}`,
        { headers: { Cookie: `rin_oauth_state=${cancelCookies.get("rin_oauth_state")}` } },
      ),
      env as never,
    );
    expect(cancelRes.status).toBe(400);
    const cancelBody = (await cancelRes.json()) as { error?: { message?: string } };
    expect(cancelBody.error?.message).toContain("access_denied");
    expect(cancelBody.error?.message).toContain("User cancelled");
  });

  test("surfaces failing getAuthorizationUrl and exchangeCodeForProfile as 502 BAD_GATEWAY instead of 500", async () => {
    const { d1 } = createTestD1();
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});

    try {
      const failingPlugin = defineServerPlugin({
        id: "oidc-failing-test",
        inject: ["auth"],
        apply(ctx) {
          const auth = ctx.require("auth");
          ctx.onDispose(
            auth.registerOAuthProvider({
              id: "bad-discovery",
              name: "Bad Discovery",
              kind: "oidc",
              isEnabled: () => true,
              createProvider: () => ({
                id: "bad-discovery",
                async getAuthorizationUrl() {
                  throw new Error(
                    "OIDC discovery failed (404) for https://idp.example/.well-known/openid-configuration",
                  );
                },
                async exchangeCodeForProfile() {
                  throw new Error("unexpected");
                },
              }),
            }),
          );
          ctx.onDispose(
            auth.registerOAuthProvider({
              id: "bad-exchange",
              name: "Bad Exchange",
              kind: "oidc",
              isEnabled: () => true,
              createProvider: () => ({
                id: "bad-exchange",
                getAuthorizationUrl: (redirectUri, state) =>
                  `https://idp.example/auth?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
                async exchangeCodeForProfile() {
                  throw new Error(`Token endpoint failed\nwith multiline ${"x".repeat(400)}`);
                },
              }),
            }),
          );
        },
      });

      const app = createAuthApp([
        {
          id: "oidc-failing-test",
          defaultEnabled: true,
          manifest: {
            id: "oidc-failing-test",
            name: "Failing Test",
            description: "",
            defaultEnabled: true,
            slots: [],
          },
          load: () => failingPlugin,
        },
      ]);
      const env = { DB: d1, JWT_SECRET: "test-secret-0123456789" };

      const startFailRes = await app.fetch(
        new Request("https://blog.example/v1/auth/oauth/bad-discovery"),
        env as never,
      );
      expect(startFailRes.status).toBe(502);
      const startFailBody = (await startFailRes.json()) as {
        error?: { code?: string; message?: string };
      };
      expect(startFailBody.error?.code).toBe("BAD_GATEWAY");
      expect(startFailBody.error?.message).toContain("bad-discovery");
      expect(startFailBody.error?.message).toContain("OIDC discovery failed (404)");

      const exchangeStartRes = await app.fetch(
        new Request("https://blog.example/v1/auth/oauth/bad-exchange"),
        env as never,
      );
      expect(exchangeStartRes.status).toBe(302);
      const cookies = parseCookieMap(exchangeStartRes);
      const state = new URL(exchangeStartRes.headers.get("location")!).searchParams.get("state")!;
      const exchangeFailRes = await app.fetch(
        new Request(
          `https://blog.example/v1/auth/oauth/bad-exchange/callback?code=abc&state=${encodeURIComponent(state)}`,
          { headers: { Cookie: `rin_oauth_state=${cookies.get("rin_oauth_state")}` } },
        ),
        env as never,
      );
      expect(exchangeFailRes.status).toBe(502);
      const exchangeFailBody = (await exchangeFailRes.json()) as {
        error?: { code?: string; message?: string };
      };
      expect(exchangeFailBody.error?.code).toBe("BAD_GATEWAY");
      expect(exchangeFailBody.error?.message).toContain("bad-exchange");
      expect(exchangeFailBody.error?.message).toContain("Token endpoint failed with multiline");
      expect(exchangeFailBody.error?.message).not.toContain("\n");
      expect(exchangeFailBody.error?.message?.endsWith("...")).toBe(true);
      expect(errorSpy).toHaveBeenCalledTimes(2);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("maps common OAuth/OIDC provider icons in resolveAuthMethodIcon", () => {
    expect(resolveAuthMethodIcon({ id: "google", kind: "oidc" })).toBe(Globe);
    expect(resolveAuthMethodIcon({ id: "microsoft", kind: "oidc" })).toBe(LayoutGrid);
    expect(resolveAuthMethodIcon({ id: "discord", kind: "oauth" })).toBe(MessageCircle);
    expect(resolveAuthMethodIcon({ id: "gitlab", kind: "oauth" })).toBe(Gitlab);
    expect(resolveAuthMethodIcon({ id: "custom", kind: "oidc" })).toBe(Shield);
    expect(resolveAuthMethodIcon({ id: "custom", icon: "key", kind: "oauth" })).toBe(KeyRound);
    expect(resolveAuthMethodIcon({ id: "custom", icon: "globe", kind: "oauth" })).toBe(Globe);
    expect(resolveAuthMethodIcon({ id: "custom", icon: "shield", kind: "oauth" })).toBe(Shield);
    expect(resolveAuthMethodIcon({ id: "unknown", kind: "oauth" })).toBe(LogIn);
  });
});
