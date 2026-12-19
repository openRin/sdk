import { beforeEach, describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { clearOidcDiscoveryCache } from "../provider/discovery.ts";
import { createAdminOAuthOidcRoutes } from "../server/routes.ts";

function createTestApp(role: "admin" | "member" | null, fetchImpl?: typeof fetch) {
  const app = new Router<ServerEnv>();
  app.onError(handleAppError);
  app.use("*", async (c, next) => {
    if (role) {
      c.set("user", {
        id: 1,
        username: role,
        displayName: role,
        role,
        email: `${role}@example.com`,
        avatarUrl: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      } as never);
    }
    await next();
  });
  app.route("/v1/admin/oauth-oidc", createAdminOAuthOidcRoutes({ fetchImpl }));
  return app;
}

describe("POST /v1/admin/oauth-oidc/discover", () => {
  beforeEach(() => {
    clearOidcDiscoveryCache();
  });

  test("returns 200 with discovered endpoints and X-Rin-Cache-Scope: none for admin", async () => {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          issuer: "https://idp.example.com",
          authorization_endpoint: "https://idp.example.com/authorize",
          token_endpoint: "https://idp.example.com/token",
          userinfo_endpoint: "https://idp.example.com/userinfo",
          scopes_supported: ["openid", "profile", "email"],
          code_challenge_methods_supported: ["S256"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const app = createTestApp("admin", mockFetch);
    const res = await app.fetch(
      new Request("https://blog.example/v1/admin/oauth-oidc/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issuerUrl: "https://idp.example.com" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Rin-Cache-Scope")).toBe("none");
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toEqual({
      ok: true,
      discoveryUrl: "https://idp.example.com/.well-known/openid-configuration",
      issuer: "https://idp.example.com",
      authorizationEndpoint: "https://idp.example.com/authorize",
      tokenEndpoint: "https://idp.example.com/token",
      userinfoEndpoint: "https://idp.example.com/userinfo",
      scopesSupported: ["openid", "profile", "email"],
      pkceSupported: true,
    });
  });

  test("returns 400 on invalid JSON, empty issuerUrl, or SSRF URL", async () => {
    const app = createTestApp("admin");

    const badJson = await app.fetch(
      new Request("https://blog.example/v1/admin/oauth-oidc/discover", {
        method: "POST",
        body: "{not-json",
      }),
    );
    expect(badJson.status).toBe(400);

    const emptyIssuer = await app.fetch(
      new Request("https://blog.example/v1/admin/oauth-oidc/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issuerUrl: "   " }),
      }),
    );
    expect(emptyIssuer.status).toBe(400);

    const ssrfIssuer = await app.fetch(
      new Request("https://blog.example/v1/admin/oauth-oidc/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issuerUrl: "https://127.0.0.1/oidc" }),
      }),
    );
    expect(ssrfIssuer.status).toBe(400);
  });

  test("returns 502 BAD_GATEWAY on upstream HTTP failure or network error", async () => {
    const notFoundFetch = (async () =>
      new Response("Not Found", { status: 404 })) as unknown as typeof fetch;
    const app404 = createTestApp("admin", notFoundFetch);
    const res404 = await app404.fetch(
      new Request("https://blog.example/v1/admin/oauth-oidc/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issuerUrl: "https://idp.example.com" }),
      }),
    );
    expect(res404.status).toBe(502);
    const body404 = (await res404.json()) as { error?: { code?: string; message?: string } };
    expect(body404.error?.code).toBe("BAD_GATEWAY");
    expect(body404.error?.message).toContain("404");

    const networkFetch = (async () => {
      throw new Error("connection reset");
    }) as unknown as typeof fetch;
    const appNet = createTestApp("admin", networkFetch);
    const resNet = await appNet.fetch(
      new Request("https://blog.example/v1/admin/oauth-oidc/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issuerUrl: "https://idp.example.com" }),
      }),
    );
    expect(resNet.status).toBe(502);
    const bodyNet = (await resNet.json()) as { error?: { code?: string; message?: string } };
    expect(bodyNet.error?.code).toBe("BAD_GATEWAY");
    expect(bodyNet.error?.message).toContain("connection reset");
  });

  test("returns 403 for non-admin user lacking site:manage permission", async () => {
    const app = createTestApp("member");
    const res = await app.fetch(
      new Request("https://blog.example/v1/admin/oauth-oidc/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issuerUrl: "https://idp.example.com" }),
      }),
    );
    expect(res.status).toBe(403);
  });
});
