import { setSafeRecord } from "./router-cookies.ts";

export interface RouterExecutionContext {
  passThroughOnException?(): void;
}

export type EnvSpec = {
  Bindings?: Record<string, any>;
  Variables?: Record<string, any>;
};

export type Next = () => Promise<void>;
export type Handler<E extends EnvSpec = any> = (
  c: RouterContext<E>,
  next: Next,
) => Response | Promise<Response | undefined> | Promise<void> | void;
export type MiddlewareHandler<E extends EnvSpec = any> = Handler<E>;
export type ErrorHandler<E extends EnvSpec = any> = (
  err: Error,
  c: RouterContext<E>,
) => Response | Promise<Response>;
export type ContentfulStatusCode = number;

function extractPathname(url: string): string {
  const schemeEnd = url.indexOf("://");
  const searchStart = schemeEnd !== -1 ? schemeEnd + 3 : 0;
  const pathStart = url.indexOf("/", searchStart);
  if (pathStart === -1) return "/";
  const qIdx = url.indexOf("?", pathStart);
  const hIdx = url.indexOf("#", pathStart);
  const end =
    qIdx === -1 ? (hIdx === -1 ? url.length : hIdx) : hIdx === -1 ? qIdx : Math.min(qIdx, hIdx);
  return url.slice(pathStart, end);
}

export class RouterContext<E extends EnvSpec = any> {
  readonly env: E["Bindings"];
  readonly executionCtx: RouterExecutionContext | undefined;
  readonly _vars = new Map<string, unknown>();
  _headers: Headers | undefined = undefined;
  readonly _valid: Record<string, unknown> = {};
  _params: Record<string, string> = {};
  _path: string;
  _res: Response | undefined;
  private _status = 200;
  private _url: URL | undefined;
  readonly req: {
    readonly raw: Request;
    readonly method: string;
    readonly url: string;
    readonly path: string;
    param(): Record<string, string>;
    param(name: string): string;
    query(): Record<string, string>;
    query(name: string): string | undefined;
    header(): Record<string, string>;
    header(name: string): string | undefined;
    json<T = any>(): Promise<T>;
    text(): Promise<string>;
    parseBody(): Promise<Record<string, string | File>>;
    valid<T = any>(target: "json" | "query"): T;
  };

  constructor(request: Request, env: E["Bindings"], executionCtx?: RouterExecutionContext) {
    this.env = env;
    this.executionCtx = executionCtx;
    this._url = undefined;
    this._path = extractPathname(request.url);

    const ctx = this;
    this.req = {
      raw: request,
      method: request.method.toUpperCase(),
      url: request.url,
      get path() {
        return ctx._path;
      },
      param(name?: string): any {
        return name === undefined ? ctx._params : (ctx._params[name] ?? "");
      },
      query(name?: string): any {
        ctx._url ??= new URL(request.url);
        const sp = ctx._url.searchParams;
        if (name !== undefined) return sp.get(name) ?? undefined;
        const out: Record<string, string> = {};
        sp.forEach((v, k) => {
          setSafeRecord(out, k, v);
        });
        return out;
      },
      header(name?: string): any {
        if (name !== undefined) return request.headers.get(name) ?? undefined;
        const out: Record<string, string> = {};
        request.headers.forEach((v, k) => {
          setSafeRecord(out, k, v);
        });
        return out;
      },
      json: <T = any>() => request.json() as Promise<T>,
      text: () => request.text(),
      async parseBody() {
        const fd = await request.formData();
        const out: Record<string, string | File> = {};
        fd.forEach((v, k) => {
          setSafeRecord(out, k, v);
        });
        return out;
      },
      valid: <T = any>(target: "json" | "query") => ctx._valid[target] as T,
    };
  }

  get<K extends keyof E["Variables"] & string>(key: K): E["Variables"][K] {
    return this._vars.get(key) as E["Variables"][K];
  }

  set<K extends keyof E["Variables"] & string>(key: K, value: E["Variables"][K]): void {
    this._vars.set(key, value);
  }

  status(code: number): void {
    this._status = code;
  }

  header(name: string, value: string, opts?: { append?: boolean }): void {
    if (this._res) {
      try {
        if (opts?.append) this._res.headers.append(name, value);
        else this._res.headers.set(name, value);
        return;
      } catch {
        this._res = new Response(this._res.body, {
          status: this._res.status,
          statusText: this._res.statusText,
          headers: new Headers(this._res.headers),
        });
        if (opts?.append) this._res.headers.append(name, value);
        else this._res.headers.set(name, value);
        return;
      }
    }
    this._headers ??= new Headers();
    if (opts?.append) this._headers.append(name, value);
    else this._headers.set(name, value);
  }

  get res(): Response {
    if (!this._res) {
      this._res = new Response(null, { status: this._status, headers: this._headers });
    }
    return this._res;
  }

  set res(response: Response) {
    this._res = response;
  }

  private mergeHeaders(
    extra?: Record<string, string>,
  ): Headers | Record<string, string> | undefined {
    if (!this._headers) {
      return extra;
    }
    const h = new Headers(this._headers);
    if (extra) {
      for (const [k, v] of Object.entries(extra)) h.set(k, v);
    }
    return h;
  }

  json(data: unknown, status = this._status, headers?: Record<string, string>): Response {
    const merged = this.mergeHeaders(headers);
    if (!merged) {
      return new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json; charset=UTF-8" },
      });
    }
    const h = merged instanceof Headers ? merged : new Headers(merged);
    if (!h.has("Content-Type")) h.set("Content-Type", "application/json; charset=UTF-8");
    return new Response(JSON.stringify(data), { status, headers: h });
  }

  text(body: string, status = this._status, headers?: Record<string, string>): Response {
    const merged = this.mergeHeaders(headers);
    if (!merged) {
      return new Response(body, {
        status,
        headers: { "Content-Type": "text/plain; charset=UTF-8" },
      });
    }
    const h = merged instanceof Headers ? merged : new Headers(merged);
    if (!h.has("Content-Type")) h.set("Content-Type", "text/plain; charset=UTF-8");
    return new Response(body, { status, headers: h });
  }

  body(data: BodyInit | null, status = this._status, headers?: Record<string, string>): Response {
    return new Response(data, { status, headers: this.mergeHeaders(headers) });
  }

  redirect(location: string, status = 302): Response {
    const h = this.mergeHeaders({ Location: location });
    return new Response(null, { status, headers: h });
  }
}

import {
  classifyPattern,
  EMPTY_PARAMS,
  matchPattern,
  matchPrefix,
  normalizePrefix,
  type PatternKind,
  stripTrailingSlashes,
} from "./router-match.ts";
