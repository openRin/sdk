import type {
  AuthMethodPublicDTO,
  AuthMethodsResponse,
  LinkedIdentitiesResponse,
  RinD1Database,
  RolesListResponse,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { listRoles } from "@openrin/core";
import type {
  AuthMethodDefinition,
  AuthService,
  OAuthProviderDefinition,
} from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requireAuth, unlinkExternalAccount } from "@openrin/server/auth";
import { setCacheScope } from "@openrin/server/cache-scope";

interface LinkedIdentityRow {
  provider: string;
  provider_user_id: string;
  created_at: string;
}

function resolveAuthService(
  provided: AuthService | undefined,
  c: { get: (key: "pluginHost") => ServerEnv["Variables"]["pluginHost"] },
): AuthService | undefined {
  return provided ?? c.get("pluginHost")?.kernel.service("auth");
}

function oauthProviderToAuthMethod(def: OAuthProviderDefinition): AuthMethodDefinition {
  const encodedId = encodeURIComponent(def.id);
  return {
    id: def.id,
    kind: def.kind ?? "oauth",
    label: def.name,
    ...(def.i18n ? { i18n: def.i18n } : {}),
    ...(def.icon ? { icon: def.icon } : {}),
    order: def.order ?? 100,
    startUrl: `/api/v1/auth/oauth/${encodedId}`,
    linkUrl: `/api/v1/auth/oauth/${encodedId}?intent=link`,
    supportsLink: true,
    isEnabled: def.isEnabled,
  };
}

export function registerAuthMethodRoutes(
  app: Router<ServerEnv>,
  providedAuthService?: AuthService,
): void {
  app.get("/methods", async (c) => {
    const authService = resolveAuthService(providedAuthService, c);
    const staticMethods = authService?.listMethods() ?? [];
    const runtimeCtx = {
      db: c.get("db") as unknown as RinD1Database,
      env: c.env as unknown as Record<string, unknown>,
    };

    const resolvedOAuthProviders = authService
      ? await authService.resolveOAuthProviders(runtimeCtx)
      : [];
    const seenIds = new Set(staticMethods.map((method) => method.id));
    const allMethods: AuthMethodDefinition[] = [...staticMethods];
    for (const providerDef of resolvedOAuthProviders) {
      if (!seenIds.has(providerDef.id)) {
        seenIds.add(providerDef.id);
        allMethods.push(oauthProviderToAuthMethod(providerDef));
      }
    }

    const evaluated = await Promise.all(
      allMethods.map(async (method) => {
        try {
          const enabled = method.isEnabled ? Boolean(await method.isEnabled(runtimeCtx)) : true;
          return { method, enabled };
        } catch (err) {
          console.error(`[auth] Failed to evaluate isEnabled for method "${method.id}":`, err);
          return { method, enabled: false };
        }
      }),
    );

    const methods: AuthMethodPublicDTO[] = evaluated
      .filter((entry) => entry.enabled)
      .map(({ method }) => ({
        id: method.id,
        kind: method.kind,
        label: method.label,
        ...(method.i18n ? { i18n: method.i18n } : {}),
        ...(method.icon ? { icon: method.icon } : {}),
        order: method.order ?? 100,
        ...(method.startUrl ? { startUrl: method.startUrl } : {}),
        ...(method.linkUrl ? { linkUrl: method.linkUrl } : {}),
        ...(method.supportsLink !== undefined ? { supportsLink: method.supportsLink } : {}),
      }))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

    const body: AuthMethodsResponse = { passwordEnabled: true, methods };
    return c.json(body);
  });

  app.get("/identities", requireAuth, async (c) => {
    const actor = c.get("user")!;
    const db = c.get("db");
    const batch = await db.batch([
      db.prepare("SELECT password_hash FROM users WHERE id = ? LIMIT 1").bind(actor.id),
      db
        .prepare(
          "SELECT provider, provider_user_id, created_at FROM oauth_accounts WHERE user_id = ? ORDER BY created_at ASC, id ASC",
        )
        .bind(actor.id),
    ]);

    const userRow = batch[0]?.results?.[0] as { password_hash: string | null } | undefined;
    const rows = (batch[1]?.results ?? []) as LinkedIdentityRow[];
    const body: LinkedIdentitiesResponse = {
      hasPassword: Boolean(userRow?.password_hash),
      items: rows.map((row) => ({
        provider: row.provider,
        providerUserId: row.provider_user_id,
        linkedAt: row.created_at,
      })),
    };
    return c.json(body);
  });

  app.delete("/identities/:provider", requireAuth, async (c) => {
    setCacheScope(c, "none");
    const actor = c.get("user")!;
    const provider = c.req.param("provider").trim();
    const res = await unlinkExternalAccount(c.get("db"), actor.id, provider);
    return c.json(res);
  });

  app.get("/roles", requireAuth, (c) => {
    const authService = resolveAuthService(providedAuthService, c);
    const items = [...(authService ? authService.listRoles() : listRoles())];
    const body: RolesListResponse = { items };
    return c.json(body);
  });
}
