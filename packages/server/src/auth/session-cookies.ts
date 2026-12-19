import { setCookie } from "@openrin/contracts/router";

export const SESSION_COOKIE_NAME = "rin_session";
export const LOGGED_IN_HINT_COOKIE_NAME = "rin_logged_in";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;

export interface SessionCookieContext {
  req: { url: string };
  header: (name: string, val: string, opts?: { append?: boolean }) => void;
}

function isHttpsRequest(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

export function setLoggedInHintCookie(
  c: SessionCookieContext,
  maxAge: number = SESSION_TTL_SECONDS,
): void {
  const isHttps = isHttpsRequest(c.req.url);
  const ctx = c as Parameters<typeof setCookie>[0];
  setCookie(ctx, LOGGED_IN_HINT_COOKIE_NAME, "1", {
    path: "/",
    secure: isHttps,
    sameSite: "Lax",
    maxAge,
  });
}

export function setSessionCookies(
  c: SessionCookieContext,
  sessionToken: string,
  maxAge: number = SESSION_TTL_SECONDS,
): void {
  const isHttps = isHttpsRequest(c.req.url);
  const ctx = c as Parameters<typeof setCookie>[0];
  setCookie(ctx, SESSION_COOKIE_NAME, sessionToken, {
    path: "/",
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    maxAge,
  });
  setLoggedInHintCookie(c, maxAge);
}

export function clearSessionCookies(c: SessionCookieContext): void {
  const isHttps = isHttpsRequest(c.req.url);
  const ctx = c as Parameters<typeof setCookie>[0];
  const expired = new Date(0);
  setCookie(ctx, SESSION_COOKIE_NAME, "", {
    path: "/",
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    maxAge: 0,
    expires: expired,
  });
  setCookie(ctx, LOGGED_IN_HINT_COOKIE_NAME, "", {
    path: "/",
    secure: isHttps,
    sameSite: "Lax",
    maxAge: 0,
    expires: expired,
  });
}
