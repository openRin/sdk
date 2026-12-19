import { describe, expect, test } from "bun:test";
import {
  decodeJwtPayload,
  getClaimByPath,
  isSafeClaimPath,
  mapClaimsToProfile,
  mergeClaimsObjects,
  validateIdTokenClaims,
} from "../provider/claims.ts";

describe("claims mapping, JWT decoding & prototype-pollution defense", () => {
  test("derives Discord CDN avatar URLs and rejects credentialed avatar URLs", () => {
    const staticDiscord = mapClaimsToProfile(
      {
        id: "123456789012345678",
        username: "wumpus",
        global_name: "Wumpus",
        email: "wumpus@discord.test",
        avatar: "abcdef1234567890",
      },
      { preset: "discord" },
      "discord-tok",
    );
    expect(staticDiscord.avatarUrl).toBe(
      "https://cdn.discordapp.com/avatars/123456789012345678/abcdef1234567890.png",
    );

    const animatedDiscord = mapClaimsToProfile(
      {
        id: "123456789012345678",
        username: "wumpus",
        avatar: "a_abcdef1234567890",
      },
      { preset: "discord" },
      "discord-tok",
    );
    expect(animatedDiscord.avatarUrl).toBe(
      "https://cdn.discordapp.com/avatars/123456789012345678/a_abcdef1234567890.gif",
    );

    const credAvatar = mapClaimsToProfile(
      { sub: "u-cred", picture: "https://user:pass@cdn.example.com/a.png" },
      { preset: "oidc" },
      "tok",
    );
    expect(credAvatar.avatarUrl).toBeNull();
  });

  test("blocks prototype-pollution claim paths including own JSON keys", () => {
    expect(isSafeClaimPath("data.profile.handle")).toBe(true);
    expect(isSafeClaimPath("__proto__")).toBe(false);
    expect(isSafeClaimPath("a.__proto__.b")).toBe(false);
    expect(isSafeClaimPath("constructor.prototype")).toBe(false);

    expect(getClaimByPath({ a: 1 }, "__proto__.polluted")).toBeUndefined();
    expect(getClaimByPath({ a: 1 }, "constructor.prototype")).toBeUndefined();

    const jsonWithOwnProto = JSON.parse(
      '{"__proto__":"evil","constructor":"bad","prototype":"nope","sub":"u1"}',
    ) as Record<string, unknown>;
    expect(getClaimByPath(jsonWithOwnProto, "__proto__")).toBeUndefined();
    expect(getClaimByPath(jsonWithOwnProto, "constructor")).toBeUndefined();
    expect(getClaimByPath(jsonWithOwnProto, "prototype")).toBeUndefined();
    expect(getClaimByPath(jsonWithOwnProto, "sub")).toBe("u1");

    const merged = mergeClaimsObjects(jsonWithOwnProto, { email: "u1@example.com" });
    expect(Object.getPrototypeOf(merged)).toBeNull();
    expect(Object.hasOwn(merged, "__proto__")).toBe(false);
    expect(Object.hasOwn(merged, "constructor")).toBe(false);
    expect(Object.hasOwn(merged, "prototype")).toBe(false);
    expect(merged.sub).toBe("u1");
    expect(merged.email).toBe("u1@example.com");
  });

  test("strictly validates JWT base64url structure and payload size", () => {
    expect(decodeJwtPayload("not-a-jwt")).toBeNull();
    expect(decodeJwtPayload(".e30.sig")).toBeNull();
    expect(decodeJwtPayload("eyJhbGciOiJub25lIn0.invalid+base64/.sig")).toBeNull();
    expect(decodeJwtPayload("eyJhbGciOiJub25lIn0.a.sig")).toBeNull();
    expect(decodeJwtPayload(`eyJhbGciOiJub25lIn0.${"a".repeat(70_000)}.sig`)).toBeNull();
  });

  test("validates id_token exp (60s skew), aud, and iss claims", () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);

    expect(() =>
      validateIdTokenClaims(
        { exp: nowSec - 55, aud: "client-1", iss: "https://idp.example.com/" },
        { clientId: "client-1", issuerUrl: "https://idp.example.com", nowMs },
      ),
    ).not.toThrow();

    expect(() =>
      validateIdTokenClaims(
        { exp: nowSec + 100, aud: ["other", "client-1"], iss: "https://idp.example.com" },
        { clientId: "client-1", issuerUrl: "https://idp.example.com/", nowMs },
      ),
    ).not.toThrow();

    expect(() =>
      validateIdTokenClaims({ exp: nowSec - 65, aud: "client-1" }, { clientId: "client-1", nowMs }),
    ).toThrow(/expired/i);

    expect(() =>
      validateIdTokenClaims({ aud: "client-1" }, { clientId: "client-1", nowMs }),
    ).toThrow(/exp/i);

    expect(() =>
      validateIdTokenClaims(
        { exp: nowSec + 100, aud: "wrong-client" },
        { clientId: "client-1", nowMs },
      ),
    ).toThrow(/audience/i);

    expect(() =>
      validateIdTokenClaims(
        { exp: nowSec + 100, aud: "client-1", iss: "https://evil.example.com" },
        { clientId: "client-1", issuerUrl: "https://idp.example.com", nowMs },
      ),
    ).toThrow(/issuer/i);
  });

  test("accepts Microsoft Entra ID multi-tenant issuers and checks tid when present", () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const tenantId = "11111111-2222-3333-4444-555555555555";

    for (const configured of [
      "https://login.microsoftonline.com/common/v2.0",
      "https://login.microsoftonline.com/organizations/v2.0",
      "https://login.microsoftonline.com/consumers/v2.0",
      "https://login.microsoftonline.com/{tenantid}/v2.0",
    ]) {
      // Matching tid
      expect(() =>
        validateIdTokenClaims(
          {
            exp: nowSec + 100,
            aud: "ms-client",
            iss: `https://login.microsoftonline.com/${tenantId}/v2.0`,
            tid: tenantId,
          },
          { clientId: "ms-client", issuerUrl: configured, nowMs },
        ),
      ).not.toThrow();

      // Absent tid
      expect(() =>
        validateIdTokenClaims(
          {
            exp: nowSec + 100,
            aud: "ms-client",
            iss: `https://login.microsoftonline.com/${tenantId}/v2.0`,
          },
          { clientId: "ms-client", issuerUrl: configured, nowMs },
        ),
      ).not.toThrow();

      // Mismatched tid must fail
      expect(() =>
        validateIdTokenClaims(
          {
            exp: nowSec + 100,
            aud: "ms-client",
            iss: `https://login.microsoftonline.com/${tenantId}/v2.0`,
            tid: "99999999-8888-7777-6666-555555555555",
          },
          { clientId: "ms-client", issuerUrl: configured, nowMs },
        ),
      ).toThrow(/issuer/i);

      // Non-Microsoft host must fail
      expect(() =>
        validateIdTokenClaims(
          {
            exp: nowSec + 100,
            aud: "ms-client",
            iss: `https://evil.example.com/${tenantId}/v2.0`,
            tid: tenantId,
          },
          { clientId: "ms-client", issuerUrl: configured, nowMs },
        ),
      ).toThrow(/issuer/i);
    }
  });
});
