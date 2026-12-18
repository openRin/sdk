import type { RinD1Database } from "@openrin/contracts";
import { deleteCookie, getCookie, Router, setCookie } from "@openrin/contracts/router";
import type { AuthService, OAuthProviderDefinition } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { issueUserSession, resolveOrCreateExternalAccount } from "@openrin/server/auth";
import { generateOpaqueToken } from "@openrin/server/crypto";
import { AppError } from "@openrin/server/errors";

const OAUTH_STATE_COOKIE = "rin_oauth_state";
const OAUTH_REDIRECT_COOKIE = "rin_oauth_redirect";
const OAUTH_INTENT_COOKIE = "rin_oauth_intent";
const OAUTH_COOKIE_MAX_AGE_SECONDS = 600;

function sanitizeRedirectTarget(raw: string | undefined): string {
  if (!raw?.startsWith("/") || raw.startsWith("//")) {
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

function requireRegisteredProvider(
  authService: AuthService | undefined,
  providerId: string,
): OAuthProviderDefinition {
  const def = authService?.getOAuthProvider(providerId);
  if (!def) {
    throw AppError.raw("NOT_FOUND", 404, `Unknown OAuth provider "${providerId}"`);
  }
  return def;
}

export function createOAuthRoutes(providedAuthService?: AuthService) {
  const app = new Router<ServerEnv>();

  app.get("/providers", async (c) => {
    const authService = resolveAuthService(providedAuthService, c);
    const registered = authService?.listOAuthProviders() ?? [];
    const runtimeCtx = {
      db: c.get("db") as unknown as RinD1Database,
      env: c.env as unknown as Record<string, unknown>,
    };

    const evaluated = await Promise.all(
      registered.map(async (def) => ({
        def,
        enabled: Boolean(await def.isEnabled(runtimeCtx)),
      })),
    );

    const providers = evaluated
      .filter((entry) => entry.enabled)
      .map(({ def }) => ({ id: def.id, name: def.name }));

    return c.json({ providers });
  });

  app.get("/:provider", async (c) => {
    const providerId = c.req.param("provider").trim();
    const authService = resolveAuthService(providedAuthService, c);
    const def = requireRegisteredProvider(authService, providerId);
    const runtimeCtx = {
      db: c.get("db") as unknown as RinD1Database,
      env: c.env as unknown as Record<string, unknown>,
    };

    const provider = await def.createProvider(runtimeCtx);
    if (!provider) {
      throw providerNotConfiguredError(providerId);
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

    setCookie(c, OAUTH_STATE_COOKIE, state, cookieOpts);
    setCookie(c, OAUTH_REDIRECT_COOKIE, redirectTarget, cookieOpts);
    if (intent === "link") {
      setCookie(c, OAUTH_INTENT_COOKIE, "link", cookieOpts);
    } else {
      deleteCookie(c, OAUTH_INTENT_COOKIE, { path: "/" });
    }

    const callbackUrl = `${origin}/api/v1/auth/oauth/${encodeURIComponent(def.id)}/callback`;
    return c.redirect(provider.getAuthorizationUrl(callbackUrl, state), 302);
  });

  app.get("/:provider/callback", async (c) => {
    const providerId = c.req.param("provider").trim();
    const code = c.req.query("code");
    const state = c.req.query("state");
    const expectedState = getCookie(c, OAUTH_STATE_COOKIE);
    const redirectTarget = sanitizeRedirectTarget(getCookie(c, OAUTH_REDIRECT_COOKIE));
    const intent = getCookie(c, OAUTH_INTENT_COOKIE);

    deleteCookie(c, OAUTH_STATE_COOKIE, { path: "/" });
    deleteCookie(c, OAUTH_REDIRECT_COOKIE, { path: "/" });
    deleteCookie(c, OAUTH_INTENT_COOKIE, { path: "/" });

    if (!code || !state || !expectedState || state !== expectedState) {
      throw new AppError("BAD_REQUEST", 400, "oauth.invalidState");
    }

    const authService = resolveAuthService(providedAuthService, c);
    const def = requireRegisteredProvider(authService, providerId);
    const db = c.get("db");
    const runtimeCtx = {
      db: db as unknown as RinD1Database,
      env: c.env as unknown as Record<string, unknown>,
    };

    const provider = await def.createProvider(runtimeCtx);
    if (!provider) {
      throw providerNotConfiguredError(providerId);
    }

    const activeUser = c.get("user");
    const isLinkFlow = intent === "link";
    if (isLinkFlow && !activeUser) {
      throw new AppError("UNAUTHORIZED", 401, "auth.required");
    }

    const origin = new URL(c.req.url).origin;
    const callbackUrl = `${origin}/api/v1/auth/oauth/${encodeURIComponent(def.id)}/callback`;
    const profile = await provider.exchangeCodeForProfile(code, callbackUrl);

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
