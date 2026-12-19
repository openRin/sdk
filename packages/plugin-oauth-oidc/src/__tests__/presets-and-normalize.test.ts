import { describe, expect, test } from "bun:test";
import { loadOAuthOidcAdminLocale } from "../i18n/admin-async.ts";
import { OAUTH_OIDC_ADMIN_DICTIONARIES } from "../i18n/index.ts";
import {
  normalizeAndMergeProvidersInput,
  normalizeStoredConfig,
  toAdminProvider,
} from "../lib/normalize.ts";
import { getOAuthPreset, OAUTH_PRESET_LIST, OAUTH_PRESETS } from "../lib/presets.ts";
import {
  isProviderReady,
  isReservedProviderId,
  isValidProviderId,
  type StoredGenericOAuthProvider,
} from "../lib/types.ts";
import { assertSafeHttpsUrl, isSafeHttpsUrl } from "../provider/discovery.ts";

function makeProvider(
  overrides: Partial<StoredGenericOAuthProvider> = {},
): StoredGenericOAuthProvider {
  return {
    id: "google",
    name: "Google",
    preset: "google",
    enabled: true,
    clientId: "cid-123",
    clientSecret: "super-secret-value",
    issuerUrl: "https://accounts.google.com",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    scopes: "openid email profile",
    usePkce: true,
    tokenAuthMethod: "client_secret_post",
    claimMapping: {},
    allowSignUp: false,
    defaultRole: "member",
    icon: "google",
    order: 20,
    ...overrides,
  };
}

describe("presets & provider ID validation", () => {
  test("defines all 7 official presets with expected defaults", () => {
    expect(OAUTH_PRESET_LIST.map((p) => p.id)).toEqual([
      "github",
      "google",
      "microsoft",
      "discord",
      "gitlab",
      "oidc",
      "custom",
    ]);
    expect(OAUTH_PRESETS.github.usePkce).toBe(false);
    expect(OAUTH_PRESETS.github.scopes).toBe("read:user user:email");
    expect(OAUTH_PRESETS.google.usePkce).toBe(true);
    expect(OAUTH_PRESETS.discord.scopes).toBe("identify email");
    expect(OAUTH_PRESETS.oidc.requiresDiscovery).toBe(true);
    expect(getOAuthPreset("unknown").id).toBe("custom");
  });

  test("enforces slug format, allows github, and rejects reserved IDs", () => {
    expect(isValidProviderId("github")).toBe(true);
    expect(isValidProviderId("GitHub")).toBe(true);
    expect(isValidProviderId("google")).toBe(true);
    expect(isValidProviderId("company-sso-2")).toBe(true);
    expect(isValidProviderId("a1")).toBe(true);

    expect(isReservedProviderId("login")).toBe(true);
    expect(isReservedProviderId("callback")).toBe(true);
    expect(isValidProviderId("login")).toBe(false);
    expect(isValidProviderId("callback")).toBe(false);
    expect(isValidProviderId("password")).toBe(false);
    expect(isValidProviderId("providers")).toBe(false);
    expect(isValidProviderId("a")).toBe(false);
    expect(isValidProviderId("-leading-hyphen")).toBe(false);
    expect(isValidProviderId("has_underscore")).toBe(false);
    expect(isValidProviderId("a".repeat(33))).toBe(false);
  });

  test("rejects non-HTTPS and SSRF URLs", () => {
    expect(isSafeHttpsUrl("https://accounts.google.com")).toBe(true);
    expect(isSafeHttpsUrl("https://auth.example.com/application/o/rin/")).toBe(true);
    expect(isSafeHttpsUrl("https://172.15.0.1/oauth")).toBe(true);
    expect(isSafeHttpsUrl("https://172.32.0.1/oauth")).toBe(true);
    expect(isSafeHttpsUrl("https://[2606:4700:4700::1111]/oauth")).toBe(true);

    const blockedUrls = [
      "http://accounts.google.com",
      "https://localhost/oauth",
      "https://localhost./oauth",
      "https://sub.localhost/oauth",
      "https://metadata/oauth",
      "https://intranet/oauth",
      "https://redis:8443/oauth",
      "https://idp.local/oauth",
      "https://idp.internal/oauth",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://0.0.0.0/oauth",
      "https://127.0.0.1/oauth",
      "https://127.1/oauth",
      "https://10.0.0.1/oauth",
      "https://172.16.0.5/oauth",
      "https://172.31.255.255/oauth",
      "https://192.168.1.10/oauth",
      "https://169.254.169.254/latest/meta-data/",
      "https://100.64.0.1/oauth",
      "https://224.0.0.1/oauth",
      "https://2130706433/oauth",
      "https://0x7f000001/oauth",
      "https://0177.0.0.1/oauth",
      "https://[::]/oauth",
      "https://[::1]/oauth",
      "https://[0:0:0:0:0:0:0:1]/oauth",
      "https://[::127.0.0.1]/oauth",
      "https://[fc00::1]/oauth",
      "https://[fd12:3456::1]/oauth",
      "https://[fe80::1]/oauth",
      "https://[febf::1]/oauth",
      "https://[fec0::1]/oauth",
      "https://[ff02::1]/oauth",
      "https://[::ffff:127.0.0.1]/oauth",
      "https://[::ffff:1.1.1.1]/oauth",
      "https://[::ffff:0:127.0.0.1]/oauth",
      "https://[::ffff:169.254.169.254]/oauth",
      "https://[64:ff9b::127.0.0.1]/oauth",
      "https://[2002:7f00:1::1]/oauth",
      "https://[100::1]/oauth",
      "https://[2001:db8::1]/oauth",
      "https://user:pass@idp.example.com/oauth",
      "https://user@idp.example.com/oauth",
      "https://:pass@idp.example.com/oauth",
      "javascript:alert(1)",
    ];

    for (const url of blockedUrls) {
      expect(() => assertSafeHttpsUrl(url, "Endpoint")).toThrow();
    }
  });
});

describe("normalizeAndMergeProvidersInput & secret handling", () => {
  test("never leaks clientSecret in Admin DTO projection", () => {
    const adminDto = toAdminProvider(makeProvider());
    expect(adminDto.clientSecret).toBe("");
    expect(adminDto.hasClientSecret).toBe(true);

    const noSecretDto = toAdminProvider(makeProvider({ clientSecret: "" }));
    expect(noSecretDto.hasClientSecret).toBe(false);
  });

  test("preserves existing clientSecret when omitted, rotates when provided, clears when requested", () => {
    const existing = [
      makeProvider({ id: "google", clientSecret: "secret-google-1" }),
      makeProvider({ id: "gitlab", preset: "gitlab", name: "GitLab", clientSecret: "secret-gl-1" }),
      makeProvider({
        id: "authentik",
        preset: "oidc",
        name: "Authentik",
        issuerUrl: "https://auth.example.com/o/rin",
        authorizationUrl: "",
        tokenUrl: "",
        userinfoUrl: "",
        clientSecret: "secret-ak-1",
      }),
    ];

    const merged = normalizeAndMergeProvidersInput(
      [
        { ...toAdminProvider(existing[0]!), clientSecret: "" },
        { ...toAdminProvider(existing[1]!), clientSecret: "secret-gl-2" },
        { ...toAdminProvider(existing[2]!), clientSecret: "", clearClientSecret: true },
      ],
      existing,
    );

    expect(merged[0]!.clientSecret).toBe("secret-google-1");
    expect(merged[1]!.clientSecret).toBe("secret-gl-2");
    expect(merged[2]!.clientSecret).toBe("");
  });

  test("rejects reserved IDs, duplicate IDs, and missing endpoints on enabled providers", () => {
    expect(() => normalizeAndMergeProvidersInput([makeProvider({ id: "login" })], [])).toThrow(
      /reserved/i,
    );

    expect(() =>
      normalizeAndMergeProvidersInput(
        [makeProvider({ id: "google" }), makeProvider({ id: "google" })],
        [],
      ),
    ).toThrow(/duplicate/i);

    expect(() =>
      normalizeAndMergeProvidersInput(
        [
          makeProvider({
            id: "custom-sso",
            preset: "custom",
            issuerUrl: "",
            authorizationUrl: "",
            tokenUrl: "",
            enabled: true,
          }),
        ],
        [],
      ),
    ).toThrow(/Issuer URL/i);
  });

  test("normalizes stored config safely and evaluates readiness", () => {
    const normalized = normalizeStoredConfig({
      providers: [
        makeProvider({ id: "login" }),
        makeProvider({ id: "google", clientSecret: "sec" }),
      ],
    });
    expect(normalized.providers).toHaveLength(1);
    expect(normalized.providers[0]!.id).toBe("google");

    expect(isProviderReady(makeProvider())).toBe(true);
    expect(isProviderReady(makeProvider({ enabled: false }))).toBe(false);
    expect(isProviderReady(makeProvider({ clientSecret: "" }))).toBe(false);
    expect(
      isProviderReady(
        makeProvider({
          id: "public-oidc",
          preset: "oidc",
          issuerUrl: "https://auth.example.com",
          authorizationUrl: "",
          tokenUrl: "",
          clientSecret: "",
          usePkce: true,
        }),
      ),
    ).toBe(true);

    const sanitized = normalizeAndMergeProvidersInput(
      [
        makeProvider({
          claimMapping: {
            idField: "__proto__",
            usernameField: "data.profile.handle",
            displayNameField: "a.prototype.b",
            emailField: "constructor",
            avatarField: "avatar_url",
          },
        }),
      ],
      [],
    );
    expect(sanitized[0]!.claimMapping).toEqual({
      usernameField: "data.profile.handle",
      avatarField: "avatar_url",
    });
  });
});

describe("4-locale i18n parity", () => {
  test("all 4 locale dictionaries match en keys and lazy loader resolves every locale", async () => {
    const enKeys = Object.keys(OAUTH_OIDC_ADMIN_DICTIONARIES.en.oauthOidc).sort();
    for (const locale of ["zh-CN", "zh-TW", "ja"] as const) {
      expect(Object.keys(OAUTH_OIDC_ADMIN_DICTIONARIES[locale].oauthOidc).sort()).toEqual(enKeys);
      const loaded = await loadOAuthOidcAdminLocale(locale);
      expect(loaded).toBeDefined();
    }
    expect(await loadOAuthOidcAdminLocale("en")).toBeDefined();
  });
});
