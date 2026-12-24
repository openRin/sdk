import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { isD1ReadOnlyOrQuotaError } from "@openrin/server/errors";

export const authServerPlugin = defineServerPlugin({
  id: "auth",
  name: "Authentication & Users",
  description: "Session authentication, API tokens, users, and initial setup",
  defaultEnabled: true,
  ownedTables: ["users", "oauth_accounts", "sessions", "api_tokens"],
  inject: { required: ["router", "auth"], optional: ["cron"] },
  apply(ctx) {
    const router = ctx.require("router");
    const auth = ctx.require("auth");
    ctx.onDispose(
      router.lazy("/v1/auth/oauth", () =>
        import("./server/oauth.ts").then((m) => m.createOAuthRoutes(auth)),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/auth", () =>
        import("./server/auth.ts").then((m) => m.createAuthRoutes(auth)),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/tokens", () =>
        import("./server/tokens.ts").then((m) => m.createTokenRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/users", () =>
        import("./server/users.ts").then((m) => m.createUserRoutes(auth)),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/setup", () =>
        import("./server/setup.ts").then((m) => m.createSetupRoutes()),
      ),
    );

    ctx.inject(["cron"], (cronCtx) => {
      const cron = cronCtx.require("cron");
      cronCtx.onDispose(
        cron.register("auth:prune-sessions", async (cCtx) => {
          const db = cCtx.db as unknown as D1Database;
          const nowIso = new Date().toISOString();
          try {
            const expired = await db
              .prepare("SELECT 1 AS hit FROM sessions WHERE expires_at < ? LIMIT 1")
              .bind(nowIso)
              .first<{ hit?: number }>();
            if (!expired) return;
            await db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowIso).run();
          } catch (err) {
            if (isD1ReadOnlyOrQuotaError(err)) {
              console.warn("[auth] Skipping expired session prune while D1 cannot write:", err);
              return;
            }
            console.warn("[auth] Failed to prune expired sessions:", err);
          }
        }),
      );
    });
  },
});

export default authServerPlugin;
