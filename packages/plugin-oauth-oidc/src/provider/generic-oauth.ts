import type { OAuthProfile } from "@openrin/plugin-kernel/server";
import { getOAuthPreset } from "../lib/presets.ts";
import type {
  DynamicOAuthProvider,
  OAuthPkceChallenge,
  OAuthTokenExchangeOptions,
  StoredGenericOAuthProvider,
} from "../lib/types.ts";
import { assertSafeHttpsUrl } from "../lib/url-safety.ts";
import {
  decodeJwtPayload,
  mapClaimsToProfile,
  mergeClaimsObjects,
  validateIdTokenClaims,
} from "./claims.ts";
import { discoverOidcEndpoints } from "./discovery.ts";
import { cancelResponseBody, DEFAULT_MAX_JSON_BYTES, readBoundedJson } from "./http.ts";

interface ResolvedEndpoints {
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly userinfoUrl: string;
  readonly issuer?: string;
}

const REQUEST_TIMEOUT_MS = 10_000;
export const TOKEN_RESPONSE_MAX_BYTES = DEFAULT_MAX_JSON_BYTES;
export const USERINFO_RESPONSE_MAX_BYTES = DEFAULT_MAX_JSON_BYTES;

function encodeBasicCredentials(clientId: string, clientSecret: string): string {
  const bytes = new TextEncoder().encode(`${clientId}:${clientSecret}`);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function asNonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

export class GenericOAuthProvider implements DynamicOAuthProvider {
  readonly id: string;
  readonly usePkce: boolean;

  constructor(
    private readonly config: StoredGenericOAuthProvider,
    private readonly fetchImpl?: typeof fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.id = config.id;
    this.usePkce = Boolean(config.usePkce);
  }

  private runFetch(url: string, init: RequestInit): Promise<Response> {
    const fn = this.fetchImpl;
    return fn && fn !== globalThis.fetch ? fn(url, init) : fetch(url, init);
  }

  private async resolveEndpoints(): Promise<ResolvedEndpoints> {
    let authorizationUrl = this.config.authorizationUrl.trim();
    let tokenUrl = this.config.tokenUrl.trim();
    let userinfoUrl = this.config.userinfoUrl.trim();
    let issuer = this.config.issuerUrl.trim() || undefined;

    if ((!authorizationUrl || !tokenUrl) && issuer) {
      const discovered = await discoverOidcEndpoints(issuer, {
        fetchImpl: this.fetchImpl,
        now: this.now,
      });
      authorizationUrl = authorizationUrl || discovered.authorizationEndpoint;
      tokenUrl = tokenUrl || discovered.tokenEndpoint;
      userinfoUrl = userinfoUrl || discovered.userinfoEndpoint || "";
      issuer = discovered.issuer ?? issuer;
    }

    if (!authorizationUrl || !tokenUrl) {
      throw new Error(`OAuth provider "${this.id}" is missing authorization or token endpoint`);
    }

    return {
      authorizationUrl: assertSafeHttpsUrl(authorizationUrl, "Authorization URL"),
      tokenUrl: assertSafeHttpsUrl(tokenUrl, "Token URL"),
      userinfoUrl: userinfoUrl ? assertSafeHttpsUrl(userinfoUrl, "Userinfo URL") : "",
      ...(issuer ? { issuer } : {}),
    };
  }

  async getAuthorizationUrl(
    redirectUri: string,
    state: string,
    pkce?: OAuthPkceChallenge,
  ): Promise<string> {
    const endpoints = await this.resolveEndpoints();
    const url = new URL(endpoints.authorizationUrl);
    const scopes = this.config.scopes.trim() || getOAuthPreset(this.config.preset).scopes;

    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    if (scopes) {
      url.searchParams.set("scope", scopes);
    }
    url.searchParams.set("state", state);

    if (this.usePkce && pkce) {
      url.searchParams.set("code_challenge", pkce.codeChallenge);
      url.searchParams.set("code_challenge_method", pkce.codeChallengeMethod);
    }

    return url.toString();
  }

  async exchangeCodeForProfile(
    code: string,
    redirectUri: string,
    options?: OAuthTokenExchangeOptions,
  ): Promise<OAuthProfile> {
    const endpoints = await this.resolveEndpoints();

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    });
    const codeVerifier = options?.codeVerifier?.trim();
    if (this.usePkce && codeVerifier) {
      body.set("code_verifier", codeVerifier);
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "OpenRin/1.0",
    };

    if (this.config.tokenAuthMethod === "client_secret_basic" && this.config.clientSecret) {
      headers.Authorization = `Basic ${encodeBasicCredentials(
        this.config.clientId,
        this.config.clientSecret,
      )}`;
    } else {
      body.set("client_id", this.config.clientId);
      if (this.config.clientSecret) {
        body.set("client_secret", this.config.clientSecret);
      }
    }

    const tokenRes = await this.runFetch(endpoints.tokenUrl, {
      method: "POST",
      headers,
      body: body.toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (tokenRes.status >= 300 && tokenRes.status < 400) {
      await cancelResponseBody(tokenRes);
      throw new Error(
        `OAuth token exchange failed for "${this.id}": unexpected redirect (${tokenRes.status})`,
      );
    }

    if (!tokenRes.ok) {
      const errorData = asRecord(
        await readBoundedJson(
          tokenRes,
          TOKEN_RESPONSE_MAX_BYTES,
          "OAuth token error response",
        ).catch(() => null),
      );
      const detail =
        asNonEmptyString(errorData?.error_description) ||
        asNonEmptyString(errorData?.error) ||
        `HTTP ${tokenRes.status}`;
      throw new Error(`OAuth token exchange failed for "${this.id}": ${detail}`);
    }

    const tokenData =
      asRecord(await readBoundedJson(tokenRes, TOKEN_RESPONSE_MAX_BYTES, "OAuth token response")) ??
      {};

    const accessToken = asNonEmptyString(tokenData.access_token);
    const idToken = asNonEmptyString(tokenData.id_token);
    const idTokenClaims = idToken ? decodeJwtPayload(idToken) : null;
    if (idTokenClaims) {
      validateIdTokenClaims(idTokenClaims, {
        clientId: this.config.clientId,
        issuerUrl: endpoints.issuer ?? this.config.issuerUrl,
        nowMs: this.now(),
      });
    }

    if (!accessToken && !idTokenClaims) {
      throw new Error(
        asNonEmptyString(tokenData.error_description) ||
          asNonEmptyString(tokenData.error) ||
          `OAuth token response for "${this.id}" is missing access_token`,
      );
    }

    let userinfoClaims: Record<string, unknown> | null = null;
    if (endpoints.userinfoUrl && accessToken) {
      const userRes = await this.runFetch(endpoints.userinfoUrl, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${accessToken}`,
          "User-Agent": "OpenRin/1.0",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (userRes.status >= 300 && userRes.status < 400) {
        await cancelResponseBody(userRes);
        if (!idTokenClaims) {
          throw new Error(
            `OAuth userinfo fetch failed for "${this.id}" (unexpected redirect ${userRes.status})`,
          );
        }
      } else if (!userRes.ok) {
        await cancelResponseBody(userRes);
        if (!idTokenClaims) {
          throw new Error(`OAuth userinfo fetch failed for "${this.id}" (${userRes.status})`);
        }
      } else {
        const parsed = await readBoundedJson(
          userRes,
          USERINFO_RESPONSE_MAX_BYTES,
          "OAuth userinfo response",
        );
        userinfoClaims = asRecord(parsed);
      }
    }

    const mergedClaims = mergeClaimsObjects(idTokenClaims, userinfoClaims);
    if (Object.keys(mergedClaims).length === 0) {
      throw new Error(
        `OAuth provider "${this.id}" returned neither userinfo claims nor a decodable id_token`,
      );
    }

    return mapClaimsToProfile(
      mergedClaims,
      {
        preset: this.config.preset,
        claimMapping: this.config.claimMapping,
      },
      accessToken || idToken,
    );
  }
}
