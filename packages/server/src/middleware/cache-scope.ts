import type { ServerEnv } from "../env.ts";
import type { MiddlewareHandler } from "../host/router.ts";
import type { HeaderWriterContext } from "./d1-session.ts";

export {
  D1_SKIP_BOOKMARK_HEADER,
  type HeaderWriterContext,
  MUTATED_HEADER,
  skipD1Bookmark,
} from "./d1-session.ts";

/** @deprecated Replaced by automatic D1 input provenance. Retained as a compat shim for external plugins. */
export const CACHE_SCOPE_HEADER = "X-Rin-Cache-Scope";
/** @deprecated Replaced by automatic D1 input provenance. */
export const CACHE_DEFER_SYNC_HEADER = "X-Rin-Cache-Defer-Sync";

/** @deprecated Replaced by automatic D1 input provenance. */
export type CacheInvalidationScope = "none" | "full" | (string & {});

/** @deprecated Replaced by automatic D1 input provenance. */
export interface CacheScopeOptions {
  deferStaticSync?: boolean;
}

/** @deprecated Replaced by automatic D1 input provenance. */
export function resourceCacheScope(
  kind: string,
  ids: number | readonly number[],
): CacheInvalidationScope {
  const normalizedKind = kind.trim();
  if (!normalizedKind) return "none";

  const list = typeof ids === "number" ? [ids] : ids;
  const seen = new Set<number>();
  for (const id of list) {
    if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
      seen.add(id);
    }
  }
  if (seen.size === 0) return "none";
  return `${normalizedKind}:${[...seen].join(",")}`;
}

/** @deprecated Replaced by automatic D1 input provenance. Zero-overhead no-op. */
export function setCacheScope(
  _c: HeaderWriterContext,
  _scope: CacheInvalidationScope,
  _options?: CacheScopeOptions,
): void {}

/** @deprecated Replaced by automatic D1 input provenance. */
export function getCacheScope(headers: Headers): string | null {
  const raw = headers.get(CACHE_SCOPE_HEADER)?.trim();
  return raw ? raw : null;
}

/** @deprecated Replaced by automatic D1 input provenance. */
export function isStaticSyncDeferred(headers: Headers): boolean {
  return headers.get(CACHE_DEFER_SYNC_HEADER)?.trim() === "1";
}

/** @deprecated Replaced by automatic D1 input provenance. Pass-through middleware. */
export function cacheScopeMiddleware(_scope: CacheInvalidationScope): MiddlewareHandler<ServerEnv> {
  return async (_c, next) => {
    await next();
  };
}
