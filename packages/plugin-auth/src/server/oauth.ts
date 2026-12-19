import { timingSafeEqual } from "node:crypto";
import type { RinD1Database } from "@openrin/contracts";
import { deleteCookie, getCookie, Router, setCookie } from "@openrin/contracts/router";
import type {
  AuthMethodRuntimeContext,
  AuthService,
  OAuthPkceChallenge,
  OAuthProviderDefinition,
} from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { issueUserSession, resolveOrCreateExternalAccount } from "@openrin/server/auth";
import { generateOpaqueToken } from "@openrin/server/crypto";
import { AppError } from "@openrin/server/errors";

const OAUTH_STATE_COOKIE = "rin_oauth_state";
const OAUTH_REDIRECT_COOKIE = "rin_oauth_redirect";
const OAUTH_INTENT_COOKIE = "rin_oauth_intent";
const OAUTH_PKCE_COOKIE = "rin_oauth_pkce";
const OAUTH_COOKIE_MAX_AGE_SECONDS = 600;
const textEncoder = new TextEncoder();

function constantTimeEqualStrings(a: string, b: string): boolean {
  const bytesA = textEncoder.encode(a);
  const bytesB = textEncoder.encode(b);
  if (bytesA.byteLength !== bytesB.byteLength) {
    return false;
  }
  return timingSafeEqual(bytesA, bytesB);
}

function verifyBoundOAuthState(
  providerId: string,
  state: string,
  expectedCookieValue: string,
): boolean {
  const separatorIndex = expectedCookieValue.lastIndexOf(":");
  if (separatorIndex <= 0 || separatorIndex === expectedCookieValue.length - 1) {
    return false;
  }
  const expectedProviderId = expectedCookieValue.slice(0, separatorIndex);
  const expectedToken = expectedCookieValue.slice(separatorIndex + 1);
  if (!constantTimeEqualStrings(providerId, expectedProviderId)) {
    return false;
  }
  return (
    constantTimeEqualStrings(state, expectedToken) &&
    constantTimeEqualStrings(`${providerId}:${state}`, expectedCookieValue)
  );
}

async function computePkceS256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const bytes = new Uint8Array(digest);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars in redirect targets
const REDIRECT_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function sanitizeRedirectTarget(raw: string | undefined): string {
  if (
    !raw?.startsWith("/") ||
    raw.startsWith("//") ||
    raw.includes("\\") ||
    REDIRECT_CONTROL_CHAR_RE.test(raw)
  ) {
    return "/";
  }
  return raw;
}

function resolveAuthService(
  provided: AuthService | undefined,
  c: { get: (key: "pluginHost") => ServerEnv["Variables"]["pluginHost"] },
): AuthService | undefined {
  return provided ?? c.get("pluginHost")?.kernel.service("auth");
}

function providerNotConfiguredError(providerId: string): AppError {
  if (providerId === "github") {
    return new AppError("BAD_REQUEST", 400, "oauth.githubNotConfigured");
  }
  return AppError.raw("BAD_REQUEST", 400, `OAuth provider "${providerId}" is not configured`);
}

async function requireRegisteredProvider(
  authService: AuthService | undefined,
  providerId: string,
  runtimeCtx: AuthMethodRuntimeContext,
): Promise<OAuthProviderDefinition> {
  const def = authService
    ? await authService.resolveOAuthProvider(providerId, runtimeCtx)
    : undefined;
  if (!def) {
    throw AppError.raw("NOT_FOUND", 404, `Unknown OAuth provider "${providerId}"`);
  }
  return def;
}

function sanitizeUpstreamError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Upstream provider error";
  return cleaned.length > 300 ? `${cleaned.slice(0, 297)}...` : cleaned;
}

export function createOAuthRoutes(providedAuthService?: AuthService) {
  const app = new Router<ServerEnv>();

  app.get("/providers", async (c) => {
    const authService = resolveAuthService(providedAuthService, c);
    const runtimeCtx: AuthMethodRuntimeContext = {
      db: c.get("db") as unknown as RinD1Database,
      env: c.env as unknown as Record<string, unknown>,
    };
    const registered = authService ? await authService.resolveOAuthProviders(runtimeCtx) : [];

    const evaluated = await Promise.all(
      registered.map(async (def) => {
        try {
          return { def, enabled: Boolean(await def.isEnabled(runtimeCtx)) };
        } catch (err) {
          console.error(`[oauth] Failed to evaluate isEnabled for provider "${def.id}":`, err);
          return { def, enabled: false };
        }
      }),
    );

    const providers = evaluated
      .filter((entry) => entry.enabled)
      .map(({ def }) => ({ id: def.id, name: def.name }));

    return c.json({ providers });
  });

  app.get("/:provider", async (c) => {
    const providerId = c.req.param("provider").trim();
    const authService = resolveAuthService(providedAuthService, c);
    const runtimeCtx: AuthMethodRuntimeContext = {
      db: c.get("db") as unknown as RinD1Database,
      env: c.env as unknown as Record<string, unknown>,
    };
    const def = await requireRegisteredProvider(authService, providerId, runtimeCtx);

    const provider = await def.createProvider(runtimeCtx);
    if (!provider) {
      throw providerNotConfiguredError(def.id);
    }

    const intent = c.req.query("intent") === "link" ? "link" : "login";
    if (intent === "link" && !c.get("user")) {
      throw new AppError("UNAUTHORIZED", 401, "auth.required");
    }

    const origin = new URL(c.req.url).origin;
    const isHttps = origin.startsWith("https:");
    const state = generateOpaqueToken(24);
    const redirectTarget = sanitizeRedirectTarget(c.req.query("redirect"));

    const cookieOpts = {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "Lax" as const,
      maxAge: OAUTH_COOKIE_MAX_AGE_SECONDS,
    };

    setCookie(c, OAUTH_STATE_COOKIE, `${def.id}:${state}`, cookieOpts);
    setCookie(c, OAUTH_REDIRECT_COOKIE, redirectTarget, cookieOpts);
    if (intent === "link") {
      setCookie(c, OAUTH_INTENT_COOKIE, "link", cookieOpts);
    } else {
      deleteCookie(c, OAUTH_INTENT_COOKIE, { path: "/" });
    }

    let pkce: OAuthPkceChallenge | undefined;
    if (provider.usePkce) {
      const codeVerifier = generateOpaqueToken(36);
      const codeChallenge = await computePkceS256Challenge(codeVerifier);
      setCookie(c, OAUTH_PKCE_COOKIE, codeVerifier, cookieOpts);
      pkce = { codeChallenge, codeChallengeMethod: "S256" };
    } else {
      deleteCookie(c, OAUTH_PKCE_COOKIE, { path: "/" });
    }

    const callbackUrl = `${origin}/api/v1/auth/oauth/${encodeURIComponent(def.id)}/callback`;
    let authUrl: string;
    try {
      authUrl = await provider.getAuthorizationUrl(callbackUrl, state, pkce);
    } catch (err) {
      if (err instanceof AppError) throw err;
      console.error(`[oauth:${def.id}] Failed to build authorization URL:`, err);
      throw AppError.raw(
        "BAD_GATEWAY",
        502,
        `OAuth provider "${def.id}" failed to start authorization: ${sanitizeUpstreamError(err)}`,
      );
    }
    return c.redirect(authUrl, 302);
  });

  app.get("/:provider/callback", async (c) => {
    const providerId = c.req.param("provider").trim();
    const code = c.req.query("code");
    const state = c.req.query("state");
    const oauthError = c.req.query("error");
    const oauthErrorDescription = c.req.query("error_description");
    const expectedState = getCookie(c, OAUTH_STATE_COOKIE);
    const redirectTarget = sanitizeRedirectTarget(getCookie(c, OAUTH_REDIRECT_COOKIE));
    const intent = getCookie(c, OAUTH_INTENT_COOKIE);
    const codeVerifier = getCookie(c, OAUTH_PKCE_COOKIE);

    deleteCookie(c, OAUTH_STATE_COOKIE, { path: "/" });
    deleteCookie(c, OAUTH_REDIRECT_COOKIE, { path: "/" });
    deleteCookie(c, OAUTH_INTENT_COOKIE, { path: "/" });
    deleteCookie(c, OAUTH_PKCE_COOKIE, { path: "/" });

    if (!state || !expectedState) {
      throw new AppError("BAD_REQUEST", 400, "oauth.invalidState");
    }

    const authService = resolveAuthService(providedAuthService, c);
    const db = c.get("db");
    const runtimeCtx: AuthMethodRuntimeContext = {
      db: db as unknown as RinD1Database,
      env: c.env as unknown as Record<string, unknown>,
    };
    const def = await requireRegisteredProvider(authService, providerId, runtimeCtx);

    if (!verifyBoundOAuthState(def.id, state, expectedState)) {
      throw new AppError("BAD_REQUEST", 400, "oauth.invalidState");
    }

    if (oauthError) {
      const trimmedError = oauthError.trim();
      const trimmedDescription = oauthErrorDescription?.trim();
      const detail = trimmedDescription ? `${trimmedError}: ${trimmedDescription}` : trimmedError;
      throw AppError.raw("BAD_REQUEST", 400, `OAuth authorization failed (${detail})`);
    }

    if (!code) {
      throw new AppError("BAD_REQUEST", 400, "oauth.invalidState");
    }

    const provider = await def.createProvider(runtimeCtx);
    if (!provider) {
      throw providerNotConfiguredError(def.id);
    }

    if (provider.usePkce && !codeVerifier) {
      throw new AppError("BAD_REQUEST", 400, "oauth.invalidState");
    }

    const activeUser = c.get("user");
    const isLinkFlow = intent === "link";
    if (isLinkFlow && !activeUser) {
      throw new AppError("UNAUTHORIZED", 401, "auth.required");
    }

    const origin = new URL(c.req.url).origin;
    const callbackUrl = `${origin}/api/v1/auth/oauth/${encodeURIComponent(def.id)}/callback`;
    let profile: Awaited<ReturnType<typeof provider.exchangeCodeForProfile>>;
    try {
      profile = await provider.exchangeCodeForProfile(
        code,
        callbackUrl,
        provider.usePkce && codeVerifier ? { codeVerifier } : undefined,
      );
    } catch (err) {
      if (err instanceof AppError) throw err;
      console.error(`[oauth:${def.id}] Failed to exchange authorization code:`, err);
      throw AppError.raw(
        "BAD_GATEWAY",
        502,
        `OAuth provider "${def.id}" failed to exchange code: ${sanitizeUpstreamError(err)}`,
      );
    }

    const resolved = await resolveOrCreateExternalAccount(db, {
      provider: def.id,
      providerUserId: profile.providerUserId,
      username: profile.username,
      displayName: profile.displayName,
      email: profile.email,
      avatarUrl: profile.avatarUrl,
      defaultRole: def.defaultRole,
      allowSignUp: def.allowSignUp,
      linkToUserId: isLinkFlow ? activeUser!.id : undefined,
    });

    const host = c.get("pluginHost");
    if (resolved.created && host) {
      await host.kernel.events.parallel("user:after-create", {
        userId: resolved.user.id,
        role: resolved.user.role,
      });
    }

    if (!isLinkFlow) {
      await issueUserSession(c, db, resolved.user, {
        mode: "cookie",
        method: `oauth:${def.id}`,
      });
    }

    return c.redirect(`${origin}${redirectTarget}`, 302);
  });

  return app;
}
