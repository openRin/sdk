import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AuthMeResponse,
  AuthMethodsResponse,
  LinkedIdentitiesResponse,
  RolesListResponse,
} from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import {
  defineServerPlugin,
  type OAuthProfile,
  type OAuthProvider,
  type ServerPluginDefinition,
} from "@openrin/plugin-kernel/server";
import { authServerPlugin } from "../../../plugin-auth/src/server.ts";
import type { RinEnv } from "../env.ts";
import { createJsonSettingsSection } from "../host/host-settings-sections.ts";
import type { RegisteredServerPluginEntry } from "../host/plugin-host.ts";
import { createApiApp } from "../index.ts";
import { hashPassword, sha256Hex } from "../infra/crypto.ts";

function createTestD1(sqlite: Database): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() =>
        (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null,
      run: async () => {
        sqlite.prepare(query).run(...(bound as SQLQueryBindings[]));
        return { success: true, results: [], meta: {} };
      },
      all: async <T = unknown>() => ({
        success: true,
        results: sqlite.prepare(query).all(...(bound as SQLQueryBindings[])) as T[],
        meta: {},
      }),
      raw: async () => [],
    }) as unknown as D1PreparedStatement;

  return {
    prepare: (query: string) => wrapStmt(query),
    dump: async () => new ArrayBuffer(0),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) =>
      Promise.all(stmts.map((s) => s.all<T>())),
    exec: async (query: string) => {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
    withSession: () => createTestD1(sqlite),
  } as unknown as D1Database;
}

function extractCookies(res: Response): string {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] };
  return (headers.getSetCookie?.() ?? []).map((raw) => raw.split(";")[0]!.trim()).join("; ");
}

function makePluginEntry(
  id: string,
  plugin: ServerPluginDefinition<Record<string, unknown>>,
): RegisteredServerPluginEntry {
  return {
    id,
    defaultEnabled: true,
    locked: false,
    manifest: { id, name: id, description: "", defaultEnabled: true, locked: false, slots: [] },
    load: () => plugin,
  };
}

async function setupEnv(extraPlugins: RegisteredServerPluginEntry[] = []) {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"), "utf8"),
  );
  const adminPat = "rin_pat_admin_test_token";
  sqlite
    .prepare(
      "INSERT INTO users (username, display_name, password_hash, role, status) VALUES ('admin', 'Admin', ?, 'admin', 'active')",
    )
    .run(await hashPassword("Password123!"));
  sqlite
    .prepare(
      "INSERT INTO api_tokens (user_id, name, token_hash, prefix) VALUES (1, 'admin', ?, 'rin_pat_')",
    )
    .run(await sha256Hex(adminPat));

  const env = { DB: createTestD1(sqlite) } as unknown as RinEnv;
  const api = createApiApp({
    plugins: [makePluginEntry("auth", authServerPlugin), ...extraPlugins],
  });
  return { sqlite, env, api, adminAuth: `Bearer ${adminPat}` };
}

describe("extensible auth methods, generic OAuth2 engine, and custom roles", () => {
  test("discovers methods/providers, runs OAuth sign-in & link, enforces lockout guard, and merges settings", async () => {
    const loginEvents: Array<{ userId: number; method: string }> = [];
    let nextProfile: OAuthProfile = {
      providerUserId: "ext-101",
      username: "alice",
      displayName: "Alice",
      email: "alice@example.test",
      avatarUrl: "https://example.test/alice.png",
      accessToken: "mock-token",
    };
    const mockProvider: OAuthProvider = {
      id: "acme",
      getAuthorizationUrl: (redirectUri, state) =>
        `https://acme.example/oauth/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
      exchangeCodeForProfile: async () => nextProfile,
    };

    const acmePlugin = defineServerPlugin({
      id: "test-acme-auth",
      inject: { required: ["auth"] },
      apply(ctx) {
        const auth = ctx.require("auth");
        ctx.onDispose(
          auth.registerOAuthProvider({
            id: "acme",
            name: "Acme SSO",
            kind: "oidc",
            icon: "key",
            order: 20,
            isEnabled: () => true,
            createProvider: () => mockProvider,
          }),
        );
        ctx.onDispose(
          auth.registerMethod({
            id: "passkey",
            kind: "passkey",
            label: "Passkey",
            order: 5,
            isEnabled: () => true,
          }),
        );
        ctx.onDispose(
          auth.registerMethod({
            id: "disabled-magic",
            kind: "magic-link",
            label: "Magic Link",
            order: 30,
            isEnabled: () => false,
          }),
        );
        ctx.on("auth:after-login", (payload) => {
          loginEvents.push(payload);
        });
        ctx.on("admin:settings-sections", (sections) => [
          ...sections,
          createJsonSettingsSection({
            id: "oauth",
            key: "oauth.acme",
            cacheScope: "none",
            defaults: { enabled: true, clientId: "acme-id" },
            toAdmin: (stored) => ({ acme: stored }),
            fromInput: (input) => {
              if (!input.acme || typeof input.acme !== "object") return undefined;
              const raw = input.acme as Record<string, unknown>;
              return { enabled: Boolean(raw.enabled), clientId: String(raw.clientId ?? "") };
            },
          }),
        ]);
      },
    });

    const legacyGithubPlugin = defineServerPlugin({
      id: "test-legacy-github",
      inject: { required: ["auth"] },
      apply(ctx) {
        const auth = ctx.require("auth");
        ctx.onDispose(
          auth.registerOAuthProvider({
            id: "github",
            name: "GitHub",
            kind: "oauth",
            icon: "github",
            order: 10,
            isEnabled: () => true,
            createProvider: () => ({
              id: "github",
              getAuthorizationUrl: (redirectUri, state) =>
                `https://github.com/login/oauth/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
              exchangeCodeForProfile: async () => nextProfile,
            }),
          }),
        );
      },
    });

    const { sqlite, env, api, adminAuth } = await setupEnv([
      makePluginEntry("test-legacy-github", legacyGithubPlugin),
      makePluginEntry("test-acme-auth", acmePlugin),
    ]);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      )
      .run(
        SETTING_KEYS.OAUTH_GITHUB,
        JSON.stringify({ enabled: true, clientId: "gh-id", clientSecret: "gh-secret" }),
        new Date().toISOString(),
      );

    const methodsJson = (await (
      await api.fetch(new Request("https://site.test/v1/auth/methods"), env)
    ).json()) as AuthMethodsResponse;
    expect(methodsJson.passwordEnabled).toBe(true);
    expect(methodsJson.methods.map((m) => m.id)).toEqual(["passkey", "github", "acme"]);
    expect(methodsJson.methods[1]?.startUrl).toBe("/api/v1/auth/oauth/github");
    expect(methodsJson.methods[2]?.kind).toBe("oidc");

    const providersJson = (await (
      await api.fetch(new Request("https://site.test/v1/auth/oauth/providers"), env)
    ).json()) as { providers: Array<{ id: string; name: string }> };
    expect(providersJson.providers).toEqual([
      { id: "github", name: "GitHub" },
      { id: "acme", name: "Acme SSO" },
    ]);

    const startRes = await api.fetch(
      new Request("https://site.test/v1/auth/oauth/acme?redirect=/welcome"),
      env,
    );
    expect(startRes.status).toBe(302);
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;
    const cbRes = await api.fetch(
      new Request(
        `https://site.test/v1/auth/oauth/acme/callback?code=code123&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: extractCookies(startRes) } },
      ),
      env,
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("https://site.test/welcome");
    const aliceCookie = extractCookies(cbRes);
    expect(aliceCookie).toContain("rin_session=");
    expect(loginEvents).toEqual([{ userId: 2, method: "oauth:acme" }]);

    const idJson = (await (
      await api.fetch(
        new Request("https://site.test/v1/auth/identities", { headers: { Cookie: aliceCookie } }),
        env,
      )
    ).json()) as LinkedIdentitiesResponse;
    expect(idJson.hasPassword).toBe(false);
    expect(idJson.items.map((i) => i.provider)).toEqual(["acme"]);
    expect(
      (
        await api.fetch(
          new Request("https://site.test/v1/auth/identities/acme", {
            method: "DELETE",
            headers: { Cookie: aliceCookie },
          }),
          env,
        )
      ).status,
    ).toBe(400);

    expect(
      (await api.fetch(new Request("https://site.test/v1/auth/oauth/acme?intent=link"), env))
        .status,
    ).toBe(401);

    const conflictStart = await api.fetch(
      new Request("https://site.test/v1/auth/oauth/acme?intent=link&redirect=/profile", {
        headers: { Authorization: adminAuth },
      }),
      env,
    );
    const conflictState = new URL(conflictStart.headers.get("location")!).searchParams.get(
      "state",
    )!;
    expect(
      (
        await api.fetch(
          new Request(
            `https://site.test/v1/auth/oauth/acme/callback?code=c&state=${encodeURIComponent(conflictState)}`,
            { headers: { Authorization: adminAuth, Cookie: extractCookies(conflictStart) } },
          ),
          env,
        )
      ).status,
    ).toBe(409);

    nextProfile = { ...nextProfile, providerUserId: "ext-admin-1", username: "admin_acme" };
    const linkStart = await api.fetch(
      new Request("https://site.test/v1/auth/oauth/acme?intent=link&redirect=/profile", {
        headers: { Authorization: adminAuth },
      }),
      env,
    );
    const linkState = new URL(linkStart.headers.get("location")!).searchParams.get("state")!;
    const linkCb = await api.fetch(
      new Request(
        `https://site.test/v1/auth/oauth/acme/callback?code=c&state=${encodeURIComponent(linkState)}`,
        { headers: { Authorization: adminAuth, Cookie: extractCookies(linkStart) } },
      ),
      env,
    );
    expect(linkCb.status).toBe(302);
    expect(
      (
        await api.fetch(
          new Request("https://site.test/v1/auth/identities/acme", {
            method: "DELETE",
            headers: { Authorization: adminAuth },
          }),
          env,
        )
      ).status,
    ).toBe(200);

    const settingsJson = (await (
      await api.fetch(
        new Request("https://site.test/v1/admin/settings", {
          headers: { Authorization: adminAuth },
        }),
        env,
      )
    ).json()) as {
      sections: {
        oauth?: { acme?: { clientId: string } };
      };
    };
    expect(settingsJson.sections.oauth?.acme?.clientId).toBe("acme-id");
  });

  test("supports custom roles in /v1/auth/roles, /v1/auth/me, and /v1/users validation", async () => {
    const customRolePlugin = defineServerPlugin({
      id: "test-custom-roles",
      inject: { required: ["auth"] },
      apply(ctx) {
        ctx.onDispose(
          ctx.require("auth").registerRole({
            id: "reviewer",
            name: "Reviewer",
            inherits: "author",
            permissions: ["reviews:approve"],
            order: 25,
          }),
        );
      },
    });
    const { env, api, adminAuth } = await setupEnv([
      makePluginEntry("test-custom-roles", customRolePlugin),
    ]);

    const rolesJson = (await (
      await api.fetch(
        new Request("https://site.test/v1/auth/roles", { headers: { Authorization: adminAuth } }),
        env,
      )
    ).json()) as RolesListResponse;
    expect(rolesJson.items.map((r) => r.id)).toContain("reviewer");

    const meJson = (await (
      await api.fetch(
        new Request("https://site.test/v1/auth/me", { headers: { Authorization: adminAuth } }),
        env,
      )
    ).json()) as AuthMeResponse;
    expect(meJson.permissions).toContain("users:manage");

    expect(
      (
        await api.fetch(
          new Request("https://site.test/v1/users", {
            method: "POST",
            headers: { Authorization: adminAuth, "Content-Type": "application/json" },
            body: JSON.stringify({ username: "rev1", password: "Password123!", role: "reviewer" }),
          }),
          env,
        )
      ).status,
    ).toBe(201);

    expect(
      (
        await api.fetch(
          new Request("https://site.test/v1/users", {
            method: "POST",
            headers: { Authorization: adminAuth, "Content-Type": "application/json" },
            body: JSON.stringify({
              username: "ghost1",
              password: "Password123!",
              role: "unregistered_role",
            }),
          }),
          env,
        )
      ).status,
    ).toBe(400);
  });
});
