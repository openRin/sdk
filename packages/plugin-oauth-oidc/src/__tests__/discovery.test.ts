import { beforeEach, describe, expect, test } from "bun:test";
import {
  buildOidcDiscoveryUrl,
  clearOidcDiscoveryCache,
  DISCOVERY_CACHE_MAX_ENTRIES,
  DISCOVERY_CACHE_TTL_MS,
  discoverOidcEndpoints,
  getOidcDiscoveryCacheSize,
} from "../provider/discovery.ts";

describe("OIDC discovery & bounded TTL cache", () => {
  beforeEach(() => {
    clearOidcDiscoveryCache();
  });

  test("normalizes issuer URL to /.well-known/openid-configuration", () => {
    expect(buildOidcDiscoveryUrl("https://auth.example.com/application/o/rin/")).toBe(
      "https://auth.example.com/application/o/rin/.well-known/openid-configuration",
    );
    expect(buildOidcDiscoveryUrl("https://auth.example.com/.well-known/openid-configuration")).toBe(
      "https://auth.example.com/.well-known/openid-configuration",
    );
  });

  test("caches discovery responses for TTL and refreshes after expiration", async () => {
    let calls = 0;
    let now = 1_000_000;

    const mockFetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({
          issuer: "https://auth.example.com",
          authorization_endpoint: "https://auth.example.com/authorize",
          token_endpoint: "https://auth.example.com/token",
          userinfo_endpoint: "https://auth.example.com/userinfo",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const first = await discoverOidcEndpoints("https://auth.example.com", {
      fetchImpl: mockFetch,
      now: () => now,
    });
    expect(first.authorizationEndpoint).toBe("https://auth.example.com/authorize");
    expect(first.tokenEndpoint).toBe("https://auth.example.com/token");
    expect(first.userinfoEndpoint).toBe("https://auth.example.com/userinfo");
    expect(calls).toBe(1);

    now += DISCOVERY_CACHE_TTL_MS - 1_000;
    const second = await discoverOidcEndpoints("https://auth.example.com/", {
      fetchImpl: mockFetch,
      now: () => now,
    });
    expect(second).toEqual(first);
    expect(calls).toBe(1);

    now += 2_000;
    await discoverOidcEndpoints("https://auth.example.com", {
      fetchImpl: mockFetch,
      now: () => now,
    });
    expect(calls).toBe(2);
  });

  test("bounds discovery cache to 32 entries", async () => {
    const mockFetch = (async (input: string | URL | Request) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const origin = new URL(url).origin;
      return new Response(
        JSON.stringify({
          authorization_endpoint: `${origin}/auth`,
          token_endpoint: `${origin}/token`,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    for (let i = 0; i < DISCOVERY_CACHE_MAX_ENTRIES + 8; i++) {
      await discoverOidcEndpoints(`https://idp-${i}.example.com`, { fetchImpl: mockFetch });
    }

    expect(getOidcDiscoveryCacheSize()).toBe(DISCOVERY_CACHE_MAX_ENTRIES);
  });

  test("rejects SSRF issuer URLs and unsafe discovered endpoints", async () => {
    await expect(discoverOidcEndpoints("https://169.254.169.254/latest")).rejects.toThrow(
      /not allowed/i,
    );

    const poisonedFetch = (async () =>
      new Response(
        JSON.stringify({
          authorization_endpoint: "https://auth.example.com/authorize",
          token_endpoint: "https://127.0.0.1/internal/token",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    await expect(
      discoverOidcEndpoints("https://auth.example.com", { fetchImpl: poisonedFetch }),
    ).rejects.toThrow(/not allowed/i);
  });

  test("passes AbortSignal timeout and redirect:manual on discovery fetch", async () => {
    let capturedInit: RequestInit | undefined;
    const mockFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      capturedInit = init;
      return new Response(
        JSON.stringify({
          authorization_endpoint: "https://auth.example.com/authorize",
          token_endpoint: "https://auth.example.com/token",
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    await discoverOidcEndpoints("https://auth.example.com", { fetchImpl: mockFetch });
    expect(capturedInit?.redirect).toBe("manual");
    expect(capturedInit?.signal).toBeInstanceOf(AbortSignal);
  });

  test("follows safe HTTPS redirects (301/302/308) including relative Location and returns final discoveryUrl", async () => {
    const visited: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      visited.push(url);
      if (visited.length === 1) {
        return new Response(null, {
          status: 301,
          headers: { Location: "/v2/.well-known/openid-configuration" },
        });
      }
      if (visited.length === 2) {
        return new Response(null, {
          status: 308,
          headers: {
            Location: "https://sso.example.com/realms/main/.well-known/openid-configuration",
          },
        });
      }
      return new Response(
        JSON.stringify({
          issuer: "https://sso.example.com/realms/main",
          authorization_endpoint: "https://sso.example.com/realms/main/auth",
          token_endpoint: "https://sso.example.com/realms/main/token",
          userinfo_endpoint: "https://sso.example.com/realms/main/userinfo",
          scopes_supported: ["openid", "profile", "email", "openid", "  "],
          code_challenge_methods_supported: ["plain", "S256"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const doc = await discoverOidcEndpoints("https://alias.example.com", { fetchImpl: mockFetch });
    expect(visited).toEqual([
      "https://alias.example.com/.well-known/openid-configuration",
      "https://alias.example.com/v2/.well-known/openid-configuration",
      "https://sso.example.com/realms/main/.well-known/openid-configuration",
    ]);
    expect(doc.discoveryUrl).toBe(
      "https://sso.example.com/realms/main/.well-known/openid-configuration",
    );
    expect(doc.issuer).toBe("https://sso.example.com/realms/main");
    expect(doc.scopesSupported).toEqual(["openid", "profile", "email"]);
    expect(doc.pkceSupported).toBe(true);
  });

  test("blocks redirects to non-HTTPS, private/metadata hosts, and >3 hops", async () => {
    const httpRedirectFetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://auth.example.com/.well-known/openid-configuration" },
      })) as unknown as typeof fetch;
    await expect(
      discoverOidcEndpoints("https://redir-http.example.com", { fetchImpl: httpRedirectFetch }),
    ).rejects.toThrow(/https:\/\//i);

    const ssrfRedirectFetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://169.254.169.254/latest/meta-data/" },
      })) as unknown as typeof fetch;
    await expect(
      discoverOidcEndpoints("https://redir-ssrf.example.com", { fetchImpl: ssrfRedirectFetch }),
    ).rejects.toThrow(/not allowed/i);

    const loopFetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://loop.example.com/.well-known/openid-configuration" },
      })) as unknown as typeof fetch;
    await expect(
      discoverOidcEndpoints("https://loop.example.com", { fetchImpl: loopFetch }),
    ).rejects.toThrow(/too many redirects/i);
  });

  test("forceRefresh bypasses discovery TTL cache", async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({
          authorization_endpoint: `https://auth.example.com/v${calls}/auth`,
          token_endpoint: `https://auth.example.com/v${calls}/token`,
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const first = await discoverOidcEndpoints("https://refresh.example.com", {
      fetchImpl: mockFetch,
    });
    expect(first.authorizationEndpoint).toBe("https://auth.example.com/v1/auth");
    expect(calls).toBe(1);

    const cached = await discoverOidcEndpoints("https://refresh.example.com", {
      fetchImpl: mockFetch,
    });
    expect(cached.authorizationEndpoint).toBe("https://auth.example.com/v1/auth");
    expect(calls).toBe(1);

    const refreshed = await discoverOidcEndpoints("https://refresh.example.com", {
      fetchImpl: mockFetch,
      forceRefresh: true,
    });
    expect(refreshed.authorizationEndpoint).toBe("https://auth.example.com/v2/auth");
    expect(calls).toBe(2);
  });

  test("rejects oversized discovery responses via Content-Length and streaming body (>128 KiB)", async () => {
    const headerOversizedFetch = (async () =>
      new Response("{}", {
        status: 200,
        headers: { "Content-Length": String(200 * 1024) },
      })) as unknown as typeof fetch;

    await expect(
      discoverOidcEndpoints("https://big-header.example.com", { fetchImpl: headerOversizedFetch }),
    ).rejects.toThrow(/exceeds maximum size/i);

    let chunksEmitted = 0;
    const streamOversizedFetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksEmitted++;
          controller.enqueue(new Uint8Array(32 * 1024).fill(65));
          if (chunksEmitted > 10) controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as unknown as typeof fetch;

    await expect(
      discoverOidcEndpoints("https://big-stream.example.com", { fetchImpl: streamOversizedFetch }),
    ).rejects.toThrow(/exceeds maximum size/i);
    expect(chunksEmitted).toBeLessThanOrEqual(6);
  });

  test("promotes hot entries for true LRU eviction when cache is full", async () => {
    let calls = 0;
    const mockFetch = (async (input: string | URL | Request) => {
      calls++;
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const origin = new URL(url).origin;
      return new Response(
        JSON.stringify({
          authorization_endpoint: `${origin}/auth`,
          token_endpoint: `${origin}/token`,
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    for (let i = 0; i < DISCOVERY_CACHE_MAX_ENTRIES; i++) {
      await discoverOidcEndpoints(`https://lru-${i}.example.com`, { fetchImpl: mockFetch });
    }
    expect(calls).toBe(DISCOVERY_CACHE_MAX_ENTRIES);

    // Touch lru-0 so lru-1 becomes the least-recently-used entry
    await discoverOidcEndpoints("https://lru-0.example.com", { fetchImpl: mockFetch });
    expect(calls).toBe(DISCOVERY_CACHE_MAX_ENTRIES);

    // Insert 33rd entry -> should evict lru-1, not lru-0
    await discoverOidcEndpoints("https://lru-new.example.com", { fetchImpl: mockFetch });
    expect(getOidcDiscoveryCacheSize()).toBe(DISCOVERY_CACHE_MAX_ENTRIES);
    expect(calls).toBe(DISCOVERY_CACHE_MAX_ENTRIES + 1);

    // lru-0 should still be a cache hit
    await discoverOidcEndpoints("https://lru-0.example.com", { fetchImpl: mockFetch });
    expect(calls).toBe(DISCOVERY_CACHE_MAX_ENTRIES + 1);

    // lru-1 should have been evicted and require a new fetch
    await discoverOidcEndpoints("https://lru-1.example.com", { fetchImpl: mockFetch });
    expect(calls).toBe(DISCOVERY_CACHE_MAX_ENTRIES + 2);
  });
});
