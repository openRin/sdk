import { v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { setCacheScope, skipD1Bookmark } from "@openrin/server/cache-scope";
import { AppError } from "@openrin/server/errors";
import { discoverOidcEndpoints } from "../provider/discovery.ts";

const DiscoverRequestSchema = v.object({
  issuerUrl: v.string(),
});

const CLIENT_URL_ERROR_RE =
  /must be a valid HTTPS URL|must use https:\/\/|must not contain credentials|must include a hostname|is not allowed/i;

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "OIDC discovery failed";
  return cleaned.length > 300 ? `${cleaned.slice(0, 297)}...` : cleaned;
}

export interface AdminOAuthOidcRoutesOptions {
  fetchImpl?: typeof fetch;
}

export function createAdminOAuthOidcRoutes(options?: AdminOAuthOidcRoutesOptions) {
  const app = new Router<ServerEnv>();

  app.post("/discover", requirePermission("site:manage"), async (c) => {
    setCacheScope(c, "none");
    skipD1Bookmark(c);

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      throw AppError.raw("BAD_REQUEST", 400, "Invalid JSON body");
    }

    const parsed = v.safeParse(DiscoverRequestSchema, rawBody);
    if (!parsed.success) {
      throw AppError.raw("BAD_REQUEST", 400, "Issuer URL is required");
    }

    const issuerUrl = parsed.output.issuerUrl.trim();
    if (!issuerUrl) {
      throw AppError.raw("BAD_REQUEST", 400, "Issuer URL is required");
    }

    try {
      const doc = await discoverOidcEndpoints(issuerUrl, {
        forceRefresh: true,
        fetchImpl: options?.fetchImpl,
      });
      return c.json({
        ok: true,
        discoveryUrl: doc.discoveryUrl,
        issuer: doc.issuer ?? null,
        authorizationEndpoint: doc.authorizationEndpoint,
        tokenEndpoint: doc.tokenEndpoint,
        userinfoEndpoint: doc.userinfoEndpoint ?? null,
        scopesSupported: doc.scopesSupported ?? [],
        pkceSupported: doc.pkceSupported ?? null,
      });
    } catch (err) {
      const message = sanitizeErrorMessage(err);
      if (CLIENT_URL_ERROR_RE.test(message) && !/Discovered /i.test(message)) {
        throw AppError.raw("BAD_REQUEST", 400, message);
      }
      return c.json(
        {
          error: {
            code: "BAD_GATEWAY",
            message,
          },
        },
        502,
      );
    }
  });

  return app;
}
