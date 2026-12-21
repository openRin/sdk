import { describe, expect, test } from "bun:test";
import { isSafeHttpsUrl } from "../lib/url-safety.ts";
import { mapClaimsToProfile, validateIdTokenClaims } from "../provider/claims.ts";
import {
  clearOidcDiscoveryCache,
  discoverOidcEndpoints,
  getOidcDiscoveryInFlightSize,
} from "../provider/discovery.ts";
import { invalidateOAuthOidcConfigCache, readCachedOAuthOidcConfig } from "../server/cache.ts";

describe("plugin-oauth-oidc synced security hardening", () => {
  test("blocks RFC 3068 / RFC 7526 192.88.99.0/24 anycast relay", () => {
    expect(isSafeHttpsUrl("https://192.88.99.1/.well-known/openid-configuration")).toBe(false);
    expect(isSafeHttpsUrl("https://192.88.99.254/oauth")).toBe(false);
  });

  test("rejects http:// avatar URLs and exact expiry boundary", () => {
    const profile = mapClaimsToProfile(
      { sub: "u1", picture: "http://example.com/avatar.png" },
      { preset: "custom" },
      "tok",
    );
    expect(profile.avatarUrl).toBeNull();

    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    expect(() =>
      validateIdTokenClaims(
        { exp: nowSec - 60, aud: "client-1", iss: "https://idp.example.com" },
        { clientId: "client-1", issuerUrl: "https://idp.example.com", nowMs },
      ),
    ).toThrow(/expired/i);
  });

  test("discovery rejects issuer mismatch and deduplicates concurrent in-flight fetches", async () => {
    clearOidcDiscoveryCache();

    await expect(
      discoverOidcEndpoints("https://idp.example.com", {
        forceRefresh: true,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              issuer: "https://evil.example.com",
              authorization_endpoint: "https://idp.example.com/auth",
              token_endpoint: "https://idp.example.com/token",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          )) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/issuer mismatch/i);

    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const fetchImpl = (async () => {
      calls += 1;
      await gate;
      return new Response(
        JSON.stringify({
          issuer: "https://dedup.example.com",
          authorization_endpoint: "https://dedup.example.com/auth",
          token_endpoint: "https://dedup.example.com/token",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const p1 = discoverOidcEndpoints("https://dedup.example.com", { fetchImpl });
    const p2 = discoverOidcEndpoints("https://dedup.example.com", { fetchImpl });
    expect(getOidcDiscoveryInFlightSize()).toBe(1);
    release();
    const [d1, d2] = await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    expect(d1.tokenEndpoint).toBe(d2.tokenEndpoint);
    expect(getOidcDiscoveryInFlightSize()).toBe(0);
  });

  test("discovery permits Entra multi-tenant {tenantid} template issuer", async () => {
    clearOidcDiscoveryCache();
    const doc = await discoverOidcEndpoints("https://login.microsoftonline.com/common/v2.0", {
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            issuer: "https://login.microsoftonline.com/{tenantid}/v2.0",
            authorization_endpoint:
              "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
            token_endpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch,
    });
    expect(doc.issuer).toBe("https://login.microsoftonline.com/{tenantid}/v2.0");
  });

  test("config cache coalesces concurrent loads and ignores invalidated stale write", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const db = {
      prepare: () => ({
        bind() {
          return this;
        },
        all: async () => {
          calls += 1;
          if (calls === 1) await gate;
          return {
            results: [
              {
                key: "oauth_oidc.config",
                value_json: JSON.stringify({
                  enabled: calls > 1,
                  providers: [],
                }),
              },
            ],
          };
        },
      }),
    } as unknown as D1Database;

    const p1 = readCachedOAuthOidcConfig(db);
    const p2 = readCachedOAuthOidcConfig(db);
    expect(calls).toBe(1);
    invalidateOAuthOidcConfigCache(db);
    release();
    await Promise.all([p1, p2]);
    // Because cache was invalidated during flight #1, the next read must fetch fresh data (#2)
    await readCachedOAuthOidcConfig(db);
    expect(calls).toBe(2);
  });
});
