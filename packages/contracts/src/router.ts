import {
  type EnvSpec,
  type ErrorHandler,
  type Handler,
  type MiddlewareHandler,
  RouterContext,
  type RouterExecutionContext,
} from "./router/router-context.ts";
import { executeResolvedMatch, runMiddlewareChain } from "./router/router-dispatch.ts";
import {
  buildWarmIndexForLayers,
  createMwLayer,
  type Layer,
  matchWarmRoute,
  type ResolvedMatch,
  resolveLayerList,
  type WarmIndex,
} from "./router/router-layers.ts";
import { classifyPattern, EMPTY_PARAMS, normalizePrefix } from "./router/router-match.ts";

export * from "./router/router-context.ts";
export * from "./router/router-cookies.ts";

export class Router<E extends EnvSpec = any> {
  private readonly layers: Layer<E>[] = [];
  private readonly _beforeDispatch: Array<
    (c: RouterContext<E>, path: string) => Promise<void> | void
  > = [];
  private readonly _beforeDispatchRan = new WeakSet<RouterContext<E>>();
  private _notFound: Handler<E> = (c) => c.text("404 Not Found", 404);
  private _onError?: ErrorHandler<E>;
  private mwCount = 0;
  private hitCount = 0;
  private warmIndex: WarmIndex<E> | null = null;

  beforeDispatch(hook: (c: RouterContext<E>, path: string) => Promise<void> | void): this {
    this._beforeDispatch.push(hook);
    return this;
  }

  _runBeforeDispatch(c: RouterContext<E>, path: string): Promise<void> | undefined {
    if (this._beforeDispatch.length === 0 || this._beforeDispatchRan.has(c)) return undefined;
    this._beforeDispatchRan.add(c);
    for (let i = 0; i < this._beforeDispatch.length; i++) {
      const res = this._beforeDispatch[i]!(c, path);
      if (res && typeof (res as PromiseLike<void>).then === "function") {
        const startIdx = i + 1;
        return (async () => {
          await res;
          for (let j = startIdx; j < this._beforeDispatch.length; j++) {
            await this._beforeDispatch[j]!(c, path);
          }
        })();
      }
    }
    return undefined;
  }

  use(pathOrHandler: string | MiddlewareHandler<E>, ...handlers: MiddlewareHandler<E>[]): this {
    this.layers.push(createMwLayer(pathOrHandler, handlers));
    this.mwCount += 1;
    this.warmIndex = null;
    return this;
  }

  useDisposable(
    pathOrHandler: string | MiddlewareHandler<E>,
    ...handlers: MiddlewareHandler<E>[]
  ): () => void {
    const layer = createMwLayer(pathOrHandler, handlers);
    const firstRouteIdx = this.layers.findIndex((l) => l.kind !== "mw");
    if (firstRouteIdx === -1) this.layers.push(layer);
    else this.layers.splice(firstRouteIdx, 0, layer);
    this.mwCount += 1;
    this.warmIndex = null;
    return () => this.removeLayer(layer);
  }

  on(methods: string | string[], path: string, ...handlers: Handler<E>[]): this {
    const { norm, kind } = classifyPattern(path);
    const method =
      typeof methods === "string"
        ? methods.toUpperCase()
        : methods.length === 1
          ? methods[0]!.toUpperCase()
          : null;
    const methodList =
      method === null && Array.isArray(methods) ? methods.map((m) => m.toUpperCase()) : null;
    this.layers.push({
      kind: "route",
      method,
      methods: methodList,
      pattern: norm,
      patternKind: kind,
      handlers,
    });
    this.warmIndex = null;
    return this;
  }

  get = (path: string, ...h: Handler<E>[]): this => this.on("GET", path, ...h);
  post = (path: string, ...h: Handler<E>[]): this => this.on("POST", path, ...h);
  put = (path: string, ...h: Handler<E>[]): this => this.on("PUT", path, ...h);
  patch = (path: string, ...h: Handler<E>[]): this => this.on("PATCH", path, ...h);
  delete = (path: string, ...h: Handler<E>[]): this => this.on("DELETE", path, ...h);
  options = (path: string, ...h: Handler<E>[]): this => this.on("OPTIONS", path, ...h);

  all(path: string, ...h: Handler<E>[]): this {
    const { norm, kind } = classifyPattern(path);
    this.layers.push({
      kind: "route",
      method: "*",
      methods: null,
      pattern: norm,
      patternKind: kind,
      handlers: h,
    });
    this.warmIndex = null;
    return this;
  }

  route(prefix: string, sub: Router<E>): this {
    this.layers.push({ kind: "mount", prefix: normalizePrefix(prefix), sub });
    this.warmIndex = null;
    return this;
  }

  routeDisposable(prefix: string, sub: Router<E>): () => void {
    const layer: Layer<E> = { kind: "mount", prefix: normalizePrefix(prefix), sub };
    this.layers.push(layer);
    this.warmIndex = null;
    return () => this.removeLayer(layer);
  }

  lazy(prefix: string, loader: () => Promise<Router<E>>): this {
    this.layers.push({ kind: "mount", prefix: normalizePrefix(prefix), loader });
    this.warmIndex = null;
    return this;
  }

  lazyDisposable(prefix: string, loader: () => Promise<Router<E>>): () => void {
    const layer: Layer<E> = { kind: "mount", prefix: normalizePrefix(prefix), loader };
    this.layers.push(layer);
    this.warmIndex = null;
    return () => this.removeLayer(layer);
  }

  private removeLayer(layer: Layer<E>): void {
    const idx = this.layers.indexOf(layer);
    if (idx !== -1) {
      this.layers.splice(idx, 1);
      if (layer.kind === "mw") this.mwCount = Math.max(0, this.mwCount - 1);
      this.warmIndex = null;
    }
  }

  notFound(handler: Handler<E>): this {
    this._notFound = handler;
    return this;
  }

  onError(handler: ErrorHandler<E>): this {
    this._onError = handler;
    return this;
  }

  private getWarmIndex(): WarmIndex<E> | null {
    this.hitCount += 1;
    if (this.hitCount < 2) return null;
    if (!this.warmIndex) {
      this.warmIndex = buildWarmIndexForLayers(this.layers);
    }
    return this.warmIndex;
  }

  async _resolve(
    path: string,
    method: string,
    c: RouterContext<E>,
  ): Promise<ResolvedMatch<E> | null> {
    const pendingBd = this._runBeforeDispatch(c, path);
    if (pendingBd) await pendingBd;

    const warm = this.getWarmIndex();
    if (warm) {
      const { resolved, mws } = await matchWarmRoute(warm, path, method, c, this.mwCount);
      if (!resolved) return null;
      if (mws.length > 0) resolved.mws = mws;
      return resolved;
    }

    const mws: Handler<E>[] = [];
    const resolved = await resolveLayerList(this.layers, path, method, c, mws);
    if (!resolved) return null;
    if (mws.length > 0) resolved.mws = mws;
    return resolved;
  }

  async _dispatch(
    c: RouterContext<E>,
    path: string,
    preResolved?: ResolvedMatch<E>,
    preResolvedMws?: Handler<E>[],
  ): Promise<boolean> {
    const pendingBd = this._runBeforeDispatch(c, path);
    if (pendingBd) await pendingBd;

    const method = c.req.method;
    let mws: Handler<E>[] = preResolvedMws ?? [];
    let resolved: ResolvedMatch<E> | null = preResolved ?? null;

    if (!preResolved) {
      const warm = this.getWarmIndex();
      if (warm) {
        const hit = await matchWarmRoute(warm, path, method, c, this.mwCount);
        mws = hit.mws;
        resolved = hit.resolved;
      } else {
        resolved = await resolveLayerList(this.layers, path, method, c, mws);
      }
    }

    if (!resolved && mws.length === 0) return false;

    const prevParams = c._params;
    const matchedParams = resolved?.kind === "route" ? resolved.params : EMPTY_PARAMS;
    if (matchedParams !== EMPTY_PARAMS) {
      c._params =
        Object.keys(prevParams).length === 0 ? matchedParams : { ...prevParams, ...matchedParams };
    }

    await runMiddlewareChain(
      c,
      mws,
      () => executeResolvedMatch(c, resolved, this._notFound),
      this._onError,
    );
    c._params = prevParams;
    return true;
  }

  fetch = async (
    request: Request,
    env: E["Bindings"] = {} as E["Bindings"],
    executionCtx?: RouterExecutionContext,
  ): Promise<Response> => {
    const c = new RouterContext<E>(request, env, executionCtx);
    try {
      const handled = await this._dispatch(c, c._path);
      if (!handled || !c._res) {
        const nf = await this._notFound(c, async () => {});
        if (nf instanceof Response) c.res = nf;
      }
      return c.res;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      return this._onError
        ? await this._onError(error, c)
        : c.text(error.message || "Internal Server Error", 500);
    }
  };

  request(input: string | Request, init?: RequestInit, env?: E["Bindings"]): Promise<Response> {
    const req =
      input instanceof Request
        ? input
        : new Request(input.startsWith("http") ? input : `http://localhost${input}`, init);
    return this.fetch(req, env);
  }
}
