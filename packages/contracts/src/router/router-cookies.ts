import type { EnvSpec, RouterContext } from "./router-context.ts";

export interface CookieOptions {
  path?: string;
  domain?: string;
  maxAge?: number;
  expires?: Date;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
}

export function setSafeRecord(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      setSafeRecord(out, k, decodeURIComponent(v));
    } catch {
      setSafeRecord(out, k, v);
    }
  }
  return out;
}

export function getCookie(c: RouterContext<any>, name: string): string | undefined {
  return parseCookies(c.req.header("cookie") ?? null)[name];
}

export function setCookie(
  c: RouterContext<any>,
  name: string,
  value: string,
  opts: CookieOptions = {},
): void {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (opts.path) parts.push(`Path=${opts.path}`);
  if (opts.domain) parts.push(`Domain=${opts.domain}`);
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.expires) parts.push(`Expires=${opts.expires.toUTCString()}`);
  if (opts.httpOnly) parts.push("HttpOnly");
  if (opts.secure) parts.push("Secure");
  if (opts.sameSite) parts.push(`SameSite=${opts.sameSite}`);
  c.header("Set-Cookie", parts.join("; "), { append: true });
}

export function deleteCookie(
  c: RouterContext<any>,
  name: string,
  opts: Pick<CookieOptions, "path" | "domain"> = {},
): void {
  setCookie(c, name, "", { ...opts, maxAge: 0, expires: new Date(0) });
}
