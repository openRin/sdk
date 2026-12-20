import { beforeEach, describe, expect, test } from "bun:test";
import type { StoredGenericOAuthProvider } from "../lib/types.ts";
import { clearOidcDiscoveryCache } from "../provider/discovery.ts";
import { GenericOAuthProvider } from "../provider/generic-oauth.ts";

function requestUrl(input: string | URL | Request): string {
  return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

function createFakeJwt(payload: Record<string, unknown>): string {
  const encodePart = (obj: unknown) => {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  };
  return `${encodePart({ alg: "RS256", typ: "JWT" })}.${encodePart(payload)}.signature`;
}

function makeConfig(
  overrides: Partial<StoredGenericOAuthProvider> = {},
): StoredGenericOAuthProvider {
  return {
    id: "oidc-test",
    name: "Test OIDC",
    preset: "oidc",
    enabled: true,
    clientId: "client-id-1",
    clientSecret: "client-secret-1",
    issuerUrl: "",
    authorizationUrl: "https://idp.example.com/authorize",
    tokenUrl: "https://idp.example.com/token",
    userinfoUrl: "https://idp.example.com/userinfo",
    scopes: "openid email profile",
    usePkce: true,
    tokenAuthMethod: "client_secret_post",
    claimMapping: {},
    allowSignUp: false,
    defaultRole: "member",
    icon: "oidc",
    order: 20,
    ...overrides,
  };
}

describe("GenericOAuthProvider", () => {
  beforeEach(() => {
    clearOidcDiscoveryCache();
  });

  test("builds authorization URL with PKCE S256 when enabled and omits when disabled", async () => {
    const pkceProvider = new GenericOAuthProvider(makeConfig({ usePkce: true }));
    const authUrl = new URL(
      await pkceProvider.getAuthorizationUrl(
        "https://blog.example.com/api/v1/auth/oauth/oidc-test/callback",
        "state-xyz",
        { codeChallenge: "challenge-abc", codeChallengeMethod: "S256" },
      ),
    );
    expect(authUrl.origin + authUrl.pathname).toBe("https://idp.example.com/authorize");
    expect(authUrl.searchParams.get("client_id")).toBe("client-id-1");
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("state")).toBe("state-xyz");
    expect(authUrl.searchParams.get("scope")).toBe("openid email profile");
    expect(authUrl.searchParams.get("code_challenge")).toBe("challenge-abc");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");

    const nonPkceProvider = new GenericOAuthProvider(makeConfig({ usePkce: false }));
    const plainUrl = new URL(
      await nonPkceProvider.getAuthorizationUrl(
        "https://blog.example.com/api/v1/auth/oauth/oidc-test/callback",
        "state-xyz",
        { codeChallenge: "ignored", codeChallengeMethod: "S256" },
      ),
    );
    expect(plainUrl.searchParams.get("code_challenge")).toBeNull();
  });

  test("uses OIDC discovery when authorizationUrl and tokenUrl are blank", async () => {
    const requests: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const url = requestUrl(input);
      requests.push(url);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return new Response(
          JSON.stringify({
            authorization_endpoint: "https://sso.example.com/o/authorize",
            token_endpoint: "https://sso.example.com/o/token",
            userinfo_endpoint: "https://sso.example.com/o/userinfo",
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const provider = new GenericOAuthProvider(
      makeConfig({
        issuerUrl: "https://sso.example.com/o",
        authorizationUrl: "",
        tokenUrl: "",
        userinfoUrl: "",
      }),
      mockFetch,
    );

    const url = await provider.getAuthorizationUrl(
      "https://blog.example.com/api/v1/auth/oauth/oidc-test/callback",
      "st-1",
    );
    expect(url.startsWith("https://sso.example.com/o/authorize?")).toBe(true);
    expect(requests).toEqual(["https://sso.example.com/o/.well-known/openid-configuration"]);
  });

  test("exchanges code with client_secret_post + PKCE code_verifier + nested claim mapping", async () => {
    let capturedBody = "";
    let capturedAuthHeader: string | null = null as string | null;

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url === "https://idp.example.com/token") {
        capturedBody = String(init?.body ?? "");
        const headers = new Headers(init?.headers);
        capturedAuthHeader = headers.get("Authorization");
        return new Response(JSON.stringify({ access_token: "tok-post-1" }), { status: 200 });
      }
      if (url === "https://idp.example.com/userinfo") {
        return new Response(
          JSON.stringify({
            data: {
              uid: 9981,
              profile: {
                handle: "alice_dev",
                fullName: "Alice Dev",
                mail: "alice@example.com",
                photo: "https://cdn.example.com/alice.png",
              },
            },
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const provider = new GenericOAuthProvider(
      makeConfig({
        tokenAuthMethod: "client_secret_post",
        claimMapping: {
          idField: "data.uid",
          usernameField: "data.profile.handle",
          displayNameField: "data.profile.fullName",
          emailField: "data.profile.mail",
          avatarField: "data.profile.photo",
        },
      }),
      mockFetch,
    );

    const profile = await provider.exchangeCodeForProfile(
      "auth-code-1",
      "https://blog.example.com/api/v1/auth/oauth/oidc-test/callback",
      { codeVerifier: "verifier-999" },
    );

    const params = new URLSearchParams(capturedBody);
    expect(capturedAuthHeader).toBeNull();
    expect(params.get("client_id")).toBe("client-id-1");
    expect(params.get("client_secret")).toBe("client-secret-1");
    expect(params.get("code_verifier")).toBe("verifier-999");
    expect(profile).toEqual({
      providerUserId: "9981",
      username: "alice_dev",
      displayName: "Alice Dev",
      email: "alice@example.com",
      avatarUrl: "https://cdn.example.com/alice.png",
      accessToken: "tok-post-1",
    });
  });

  test("exchanges code with client_secret_basic and decodes ID token when userinfoUrl is omitted", async () => {
    let capturedBody = "";
    let capturedAuthHeader: string | null = null as string | null;
    const idToken = createFakeJwt({
      sub: "oidc-user-42",
      aud: "client-id-1",
      exp: Math.floor(Date.now() / 1000) + 300,
      preferred_username: "hanako",
      name: "山田花子",
      email: "hanako@example.jp",
      picture: "https://cdn.example.jp/hanako.jpg",
    });

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url === "https://idp.example.com/token") {
        capturedBody = String(init?.body ?? "");
        capturedAuthHeader = new Headers(init?.headers).get("Authorization");
        return new Response(JSON.stringify({ access_token: "tok-basic-1", id_token: idToken }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected userinfo call: ${url}`);
    }) as unknown as typeof fetch;

    const provider = new GenericOAuthProvider(
      makeConfig({
        userinfoUrl: "",
        tokenAuthMethod: "client_secret_basic",
      }),
      mockFetch,
    );

    const profile = await provider.exchangeCodeForProfile(
      "code-basic",
      "https://blog.example.com/api/v1/auth/oauth/oidc-test/callback",
      { codeVerifier: "verifier-basic" },
    );

    expect(capturedAuthHeader).toBe(`Basic ${btoa("client-id-1:client-secret-1")}`);
    const params = new URLSearchParams(capturedBody);
    expect(params.get("client_secret")).toBeNull();
    expect(params.get("code_verifier")).toBe("verifier-basic");
    expect(profile).toEqual({
      providerUserId: "oidc-user-42",
      username: "hanako",
      displayName: "山田花子",
      email: "hanako@example.jp",
      avatarUrl: "https://cdn.example.jp/hanako.jpg",
      accessToken: "tok-basic-1",
    });
  });

  test("enforces AbortSignal timeouts, response size caps, and public PKCE basic fallback", async () => {
    const signals: Array<AbortSignal | null | undefined> = [];
    let capturedAuthHeader: string | null = null as string | null;
    let capturedBody = "";

    const publicPkceFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal);
      const url = requestUrl(input);
      if (url === "https://idp.example.com/token") {
        capturedAuthHeader = new Headers(init?.headers).get("Authorization");
        capturedBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ access_token: "pub-tok" }), { status: 200 });
      }
      if (url === "https://idp.example.com/userinfo") {
        return new Response(JSON.stringify({ sub: "pub-user" }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const publicProvider = new GenericOAuthProvider(
      makeConfig({
        clientSecret: "",
        tokenAuthMethod: "client_secret_basic",
        usePkce: true,
      }),
      publicPkceFetch,
    );

    const profile = await publicProvider.exchangeCodeForProfile(
      "code-pub",
      "https://blog.example.com/api/v1/auth/oauth/oidc-test/callback",
      { codeVerifier: "verifier-pub" },
    );
    expect(profile.providerUserId).toBe("pub-user");
    expect(capturedAuthHeader).toBeNull();
    expect(new URLSearchParams(capturedBody).get("client_id")).toBe("client-id-1");
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);

    const oversizedTokenFetch = (async () =>
      new Response(JSON.stringify({ access_token: "x".repeat(70_000) }), {
        status: 200,
      })) as unknown as typeof fetch;
    await expect(
      new GenericOAuthProvider(makeConfig(), oversizedTokenFetch).exchangeCodeForProfile(
        "c",
        "https://blog.example.com/cb",
      ),
    ).rejects.toThrow(/exceeds maximum size/i);

    const oversizedUserinfoFetch = (async (input: string | URL | Request) =>
      requestUrl(input) === "https://idp.example.com/token"
        ? new Response(JSON.stringify({ access_token: "ok-tok" }), { status: 200 })
        : new Response(JSON.stringify({ sub: "u", pad: "y".repeat(70_000) }), {
            status: 200,
          })) as unknown as typeof fetch;
    await expect(
      new GenericOAuthProvider(makeConfig(), oversizedUserinfoFetch).exchangeCodeForProfile(
        "c",
        "https://blog.example.com/cb",
      ),
    ).rejects.toThrow(/exceeds maximum size/i);

    const malformedTokenFetch = (async () =>
      new Response(JSON.stringify({ access_token: 12345, id_token: { bad: true } }), {
        status: 200,
      })) as unknown as typeof fetch;
    await expect(
      new GenericOAuthProvider(makeConfig(), malformedTokenFetch).exchangeCodeForProfile(
        "c",
        "https://blog.example.com/cb",
      ),
    ).rejects.toThrow(/missing access_token/i);
  });

  test("never binds fetch `this` receiver to GenericOAuthProvider instance (workerd Illegal invocation)", async () => {
    async function strictFetch(this: unknown, input: string | URL | Request): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Illegal invocation: incorrect `this` reference");
      }
      const url = requestUrl(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return new Response(
          JSON.stringify({
            authorization_endpoint: "https://idp.example.com/authorize",
            token_endpoint: "https://idp.example.com/token",
            userinfo_endpoint: "https://idp.example.com/userinfo",
          }),
          { status: 200 },
        );
      }
      if (url === "https://idp.example.com/token") {
        return new Response(JSON.stringify({ access_token: "strict-tok" }), { status: 200 });
      }
      if (url === "https://idp.example.com/userinfo") {
        return new Response(JSON.stringify({ sub: "strict-user", name: "Strict" }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }

    // 1. Explicit fetchImpl passed to constructor
    const explicitProvider = new GenericOAuthProvider(
      makeConfig({ issuerUrl: "https://idp.example.com", authorizationUrl: "", tokenUrl: "" }),
      strictFetch as unknown as typeof fetch,
    );
    const explicitProfile = await explicitProvider.exchangeCodeForProfile(
      "code-1",
      "https://blog.example.com/cb",
    );
    expect(explicitProfile.providerUserId).toBe("strict-user");

    // 2. Default global fetch fallback
    const originalFetch = globalThis.fetch;
    globalThis.fetch = strictFetch as unknown as typeof fetch;
    try {
      clearOidcDiscoveryCache();
      const defaultProvider = new GenericOAuthProvider(
        makeConfig({ issuerUrl: "https://idp.example.com", authorizationUrl: "", tokenUrl: "" }),
      );
      const defaultProfile = await defaultProvider.exchangeCodeForProfile(
        "code-2",
        "https://blog.example.com/cb",
      );
      expect(defaultProfile.providerUserId).toBe("strict-user");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("uses redirect: manual on token and userinfo fetches and rejects 3xx redirects without following", async () => {
    const seenRedirects: Record<string, RequestRedirect | undefined> = {};
    let tokenCalls = 0;
    const tokenRedirectFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      seenRedirects[url] = init?.redirect;
      tokenCalls += 1;
      return new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data/" },
      });
    }) as unknown as typeof fetch;

    const tokenRedirectProvider = new GenericOAuthProvider(makeConfig(), tokenRedirectFetch);
    await expect(
      tokenRedirectProvider.exchangeCodeForProfile("code-r1", "https://blog.example.com/cb"),
    ).rejects.toThrow(/unexpected redirect \(302\)/);
    expect(tokenCalls).toBe(1);
    expect(seenRedirects["https://idp.example.com/token"]).toBe("manual");

    let userinfoCalls = 0;
    const userinfoRedirectFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      seenRedirects[url] = init?.redirect;
      if (url === "https://idp.example.com/token") {
        return new Response(JSON.stringify({ access_token: "tok-1" }), { status: 200 });
      }
      userinfoCalls += 1;
      return new Response(null, {
        status: 307,
        headers: { Location: "http://127.0.0.1/internal" },
      });
    }) as unknown as typeof fetch;

    const userinfoRedirectProvider = new GenericOAuthProvider(makeConfig(), userinfoRedirectFetch);
    await expect(
      userinfoRedirectProvider.exchangeCodeForProfile("code-r2", "https://blog.example.com/cb"),
    ).rejects.toThrow(/unexpected redirect 307/);
    expect(userinfoCalls).toBe(1);
    expect(seenRedirects["https://idp.example.com/userinfo"]).toBe("manual");
  });
});
