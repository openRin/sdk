import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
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
