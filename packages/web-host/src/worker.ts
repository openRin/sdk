import type { RinEnv } from "@openrin/server";
import { dispatchWorkerRoutes } from "./lib/router.ts";
import { buildWorkerErrorResponse } from "./lib/worker-error.ts";
import { setWorkerAppConfig, type WorkerAppConfig } from "./runtime-config.ts";
import { buildWorkerRoutes } from "./worker-routes.ts";

function applyDefaultSecurityHeaders(res: Response, pathname: string): Response {
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  const isHtml = ct.includes("text/html");
  const isAdmin = pathname === "/admin" || pathname.startsWith("/admin/");

  const missingNoSniff = !res.headers.has("X-Content-Type-Options");
  const missingReferrer = !res.headers.has("Referrer-Policy");
  const missingPerms = isAdmin && !res.headers.has("Permissions-Policy");
  const missingFrame = isHtml && isAdmin && !res.headers.has("X-Frame-Options");
  const missingCsp = isHtml && isAdmin && !res.headers.has("Content-Security-Policy");

  if (!missingNoSniff && !missingReferrer && !missingPerms && !missingFrame && !missingCsp) {
    return res;
  }

  const headers = new Headers(res.headers);
  if (missingNoSniff) headers.set("X-Content-Type-Options", "nosniff");
  if (missingReferrer) headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (missingPerms) headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (missingFrame) headers.set("X-Frame-Options", "DENY");
  if (missingCsp) headers.set("Content-Security-Policy", "frame-ancestors 'none'");

  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

async function ensurePrimaryD1Env(env: RinEnv): Promise<RinEnv> {
  if (env && typeof env === "object" && env.DB) {
    return env;
  }
  const { normalizePrimaryD1Env } = await import("@openrin/server/bindings");
  return normalizePrimaryD1Env(env);
}

export function createWorkerHandler(config: WorkerAppConfig): ExportedHandler<RinEnv> {
  setWorkerAppConfig(config);
  const routes = buildWorkerRoutes(config.hooks?.extraRoutes, config.hooks?.fastRoutes);

  return {
    async fetch(request: Request, env: RinEnv, ctx?: ExecutionContext): Promise<Response> {
      const url = new URL(request.url);
      try {
        const resolvedEnv = await ensurePrimaryD1Env(env);
        const res = await dispatchWorkerRoutes(routes, {
          request,
          url,
          pathname: url.pathname,
          env: resolvedEnv,
          ctx,
        });
        return applyDefaultSecurityHeaders(res, url.pathname);
      } catch (err) {
        console.error("[worker.fetch] Unhandled error:", err);
        return applyDefaultSecurityHeaders(buildWorkerErrorResponse(url, err), url.pathname);
      }
    },

    async scheduled(controller: ScheduledController, env: RinEnv, ctx: ExecutionContext) {
      const resolvedEnv = await ensurePrimaryD1Env(env);
      const { handleScheduled } = await import("./handlers/background.ts");
      return handleScheduled(controller, resolvedEnv, ctx);
    },

    async queue(batch: MessageBatch<unknown>, env: RinEnv, ctx: ExecutionContext) {
      const resolvedEnv = await ensurePrimaryD1Env(env);
      const { handleQueue } = await import("./handlers/background.ts");
      return handleQueue(batch, resolvedEnv, ctx);
    },

    async email(message: ForwardableEmailMessage, env: RinEnv, ctx: ExecutionContext) {
      const resolvedEnv = await ensurePrimaryD1Env(env);
      const { handleEmail } = await import("./handlers/background.ts");
      return handleEmail(message, resolvedEnv, ctx);
    },
  };
}
