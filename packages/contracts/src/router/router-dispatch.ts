import type { EnvSpec, Handler, RouterContext } from "./router-context.ts";
import { mergeStagedHeaders, type ResolvedMatch } from "./router-layers.ts";

export async function runMiddlewareChain<E extends EnvSpec>(
  c: RouterContext<E>,
  mws: Handler<E>[],
  onTerminal: () => Promise<void>,
  onError?: (err: Error, c: RouterContext<E>) => Response | Promise<Response>,
): Promise<void> {
  let idx = 0;
  const next = async (): Promise<void> => {
    try {
      if (idx < mws.length) {
        const res = await mws[idx++]!(c, next);
        if (res instanceof Response) c.res = mergeStagedHeaders(c, res);
      } else {
        await onTerminal();
      }
    } catch (err) {
      if (!onError) throw err;
      const error = err instanceof Error ? err : new Error(String(err));
      c.res = await onError(error, c);
    }
  };
  await next();
}

export async function executeResolvedMatch<E extends EnvSpec>(
  c: RouterContext<E>,
  resolved: ResolvedMatch<E> | null,
  notFound: Handler<E>,
): Promise<void> {
  if (!resolved) {
    const nf = await notFound(c, async () => {});
    if (nf instanceof Response) c.res = mergeStagedHeaders(c, nf);
    return;
  }
  if (resolved.kind === "route") {
    const chain = resolved.handlers;
    let idx = 0;
    const step = async (): Promise<void> => {
      if (idx >= chain.length) return;
      const res = await chain[idx++]!(c, step);
      if (res instanceof Response) c.res = mergeStagedHeaders(c, res);
    };
    await step();
    return;
  }
  const prevPath = c._path;
  c._path = resolved.subPath;
  try {
    await resolved.sub._dispatch(c, resolved.subPath, resolved.childMatch, resolved.childMatch.mws);
  } finally {
    c._path = prevPath;
  }
}
