import { resolveRateLimiter } from "../bindings/cf-bindings.ts";
import type { RinEnv, ServerEnv } from "../env.ts";
import type { MiddlewareHandler, RouterContext } from "../host/router.ts";
import { AppError } from "../infra/errors.ts";

export interface RateLimitOptions {
  scope: string;
  limit: number;
  windowSec?: number;
  skipAdmin?: boolean;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  backend: "cf-rate-limiter" | "disabled";
  retryAfterSec: number;
}

function resolveClientKey(c: RouterContext<ServerEnv>): string {
  const cfIp = c.req.header("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded.slice(0, 64);
  return "anon";
}

export async function checkRateLimit(
  env: RinEnv,
  options: { scope: string; key: string; limit: number; windowSec: number },
): Promise<RateLimitCheckResult> {
  const limiter = resolveRateLimiter(env);
  if (!limiter) {
    return { allowed: true, backend: "disabled", retryAfterSec: 0 };
  }

  const bucketKey = `${options.scope}:${options.key}`;
  try {
    const outcome = await limiter.binding.limit({ key: bucketKey });
    return {
      allowed: outcome.success,
      backend: "cf-rate-limiter",
      retryAfterSec: options.windowSec,
    };
  } catch (err) {
    console.warn(
      `Rate limiter binding "${limiter.bindingName}" failed, disabling rate limit for this request:`,
      err,
    );
    return { allowed: true, backend: "disabled", retryAfterSec: 0 };
  }
}

/**
 * Rate-limit middleware backed by Cloudflare Rate Limiting binding when bound,
 * and disabled (pass-through) when unbound.
 */
export function rateLimit(options: RateLimitOptions): MiddlewareHandler<ServerEnv> {
  const windowSec = Math.max(1, options.windowSec ?? 60);

  return async (c, next) => {
    if (options.skipAdmin && c.get("user")?.role === "admin") {
      await next();
      return;
    }

    const result = await checkRateLimit(c.env, {
      scope: options.scope,
      key: resolveClientKey(c),
      limit: options.limit,
      windowSec,
    });

    c.header("X-Rin-RateLimit-Backend", result.backend);

    if (!result.allowed) {
      c.header("Retry-After", String(result.retryAfterSec));
      throw new AppError("RATE_LIMITED", 429, "common.rateLimited");
    }

    await next();
  };
}
