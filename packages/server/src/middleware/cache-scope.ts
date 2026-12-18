import type { ServerEnv } from "../env.ts";
import type { MiddlewareHandler } from "../host/router.ts";

export const CACHE_SCOPE_HEADER = "X-Rin-Cache-Scope";
export const CACHE_DEFER_SYNC_HEADER = "X-Rin-Cache-Defer-Sync";
export const D1_SKIP_BOOKMARK_HEADER = "X-Rin-Skip-D1-Bookmark";
export const MUTATED_HEADER = "X-Rin-Mutated";

const LEGACY_MIRROR_DEFERRED_HEADER = "X-Rin-Mirror-Deferred";

export type CacheInvalidationScope = "none" | "full" | (string & {});

export interface CacheScopeOptions {
  deferStaticSync?: boolean;
}

export interface HeaderWriterContext {
  header(name: string, value: string): void;
}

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

export function setCacheScope(
  c: HeaderWriterContext,
  scope: CacheInvalidationScope,
  options?: CacheScopeOptions,
): void {
  c.header(CACHE_SCOPE_HEADER, scope);
  if (options?.deferStaticSync) {
    c.header(CACHE_DEFER_SYNC_HEADER, "1");
  }
}

export function getCacheScope(headers: Headers): string | null {
  const raw = headers.get(CACHE_SCOPE_HEADER)?.trim();
  return raw ? raw : null;
}

export function isStaticSyncDeferred(headers: Headers): boolean {
  return (
    headers.get(CACHE_DEFER_SYNC_HEADER)?.trim() === "1" ||
    headers.get(LEGACY_MIRROR_DEFERRED_HEADER)?.trim() === "1"
  );
}

export function skipD1Bookmark(c: HeaderWriterContext): void {
  c.header(D1_SKIP_BOOKMARK_HEADER, "1");
}

export function cacheScopeMiddleware(scope: CacheInvalidationScope): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    await next();
    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      !c.res.headers.has(CACHE_SCOPE_HEADER)
    ) {
      setCacheScope(c, scope);
    }
  };
}
