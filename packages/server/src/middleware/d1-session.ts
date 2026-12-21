import type { ServerEnv } from "../env.ts";
import {
  getCookie,
  type MiddlewareHandler,
  type RouterContext,
  setCookie,
} from "../host/router.ts";
import {
  attachWriteProvenance,
  createWriteProvenanceTracker,
  wrapD1ForWriteTrace,
} from "../infra/input-provenance.ts";
import { peekInternalContext } from "./internal-context.ts";

export const D1_SKIP_BOOKMARK_HEADER = "X-Rin-Skip-D1-Bookmark";
export const D1_BOOKMARK_COOKIE = "rin_d1_bm";
export const D1_BOOKMARK_HEADER = "X-D1-Bookmark";
export const MUTATED_HEADER = "X-Rin-Mutated";

const BOOKMARK_TTL_SECONDS = 60;
const BOOKMARK_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface HeaderWriterContext {
  header(name: string, value: string): void;
}

export function skipD1Bookmark(c: HeaderWriterContext): void {
  c.header(D1_SKIP_BOOKMARK_HEADER, "1");
}

function normalizeBookmark(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return BOOKMARK_PATTERN.test(trimmed) ? trimmed : null;
}

function consumeSkipD1BookmarkHeader(c: RouterContext<ServerEnv>): boolean {
  const raw = c.res.headers.get(D1_SKIP_BOOKMARK_HEADER);
  if (raw === null) return false;
  try {
    c.res.headers.delete(D1_SKIP_BOOKMARK_HEADER);
  } catch {
    const headers = new Headers(c.res.headers);
    headers.delete(D1_SKIP_BOOKMARK_HEADER);
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers,
    });
  }
  return raw.trim() === "1";
}

export function readD1BookmarkCookie(c: RouterContext<ServerEnv>): string | null {
  return (
    normalizeBookmark(c.req.header(D1_BOOKMARK_HEADER)) ??
    normalizeBookmark(getCookie(c, D1_BOOKMARK_COOKIE))
  );
}

function createSessionScopedD1(baseDb: D1Database, session: D1DatabaseSession): D1Database {
  return {
    prepare(query: string) {
      return session.prepare(query);
    },
    batch<T = unknown>(statements: D1PreparedStatement[]) {
      return session.batch<T>(statements);
    },
    exec(query: string) {
      return baseDb.exec(query);
    },
    withSession(constraintOrBookmark?: string) {
      if (!constraintOrBookmark || constraintOrBookmark === "first-unconstrained") {
        return session;
      }
      return baseDb.withSession(constraintOrBookmark);
    },
    dump() {
      return baseDb.dump();
    },
  } as unknown as D1Database;
}

export const d1SessionMiddleware: MiddlewareHandler<ServerEnv> = async (c, next) => {
  const inherited = peekInternalContext(c.req.raw);
  if (inherited) {
    c.set("rawDb", inherited.rawDb);
    c.set("db", inherited.db);
    const host = c.get("pluginHost");
    if (host) {
      host.state.db = inherited.rawDb;
    }
    await next();
    return;
  }

  const baseDb = c.get("rawDb");
  const incomingBookmark = readD1BookmarkCookie(c);
  const isMutating = MUTATING_METHODS.has(c.req.method);

  let session: D1DatabaseSession | null = null;
  let scopedDb = baseDb;

  if (typeof baseDb.withSession === "function") {
    session = baseDb.withSession(incomingBookmark ?? "first-unconstrained");
    scopedDb = createSessionScopedD1(baseDb, session);
  }
  const tracker = isMutating ? createWriteProvenanceTracker() : null;
  if (tracker) {
    scopedDb = wrapD1ForWriteTrace(scopedDb, tracker);
    c.set("writeProvenance", tracker);
  }
  c.set("rawDb", scopedDb);
  c.set("db", scopedDb);
  const host = c.get("pluginHost");
  if (host) {
    host.state.db = scopedDb;
  }

  await next();

  const skipBookmarkCookie = consumeSkipD1BookmarkHeader(c);
  if (session) {
    let nextBookmark: string | null = null;
    try {
      nextBookmark = normalizeBookmark(session.getBookmark() ?? undefined);
    } catch {
      nextBookmark = null;
    }
    if (nextBookmark) {
      c.header(D1_BOOKMARK_HEADER, nextBookmark);
      if (isMutating && c.res.status < 500 && !skipBookmarkCookie) {
        const isHttps = new URL(c.req.url).protocol === "https:";
        setCookie(c, D1_BOOKMARK_COOKIE, nextBookmark, {
          path: "/",
          httpOnly: true,
          secure: isHttps,
          sameSite: "Lax",
          maxAge: BOOKMARK_TTL_SECONDS,
        });
      }
    }
  }

  if (tracker) {
    attachWriteProvenance(c.res, tracker);
  }
};
