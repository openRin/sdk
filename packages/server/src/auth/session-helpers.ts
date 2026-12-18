import type { AuthTokenResponse, Role } from "@openrin/contracts";
import { setCookie } from "@openrin/contracts/router";
import { prepInsert, prepUpdate, type TableRow } from "@openrin/db";
import type { ServerPluginHost } from "../host/plugin-host.ts";
import {
  generateOpaqueToken,
  getOrCreateSigningSecret,
  sha256Hex,
  signAccessToken,
} from "../infra/crypto.ts";
import { AppError } from "../infra/errors.ts";
import { toUserDto } from "../infra/utils.ts";
import { SESSION_COOKIE_NAME } from "../middleware/auth.ts";

export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 15;

export interface SessionIssueContext {
  req: { url: string; header: (name: string) => string | undefined };
  env: { DB: D1Database };
  get: (key: "timing" | "pluginHost") => unknown;
  header: (name: string, val: string, opts?: { append?: boolean }) => void;
}

export interface IssueUserSessionOptions {
  mode: "cookie" | "token";
  method: string;
  envSecret?: string;
  preloadedSecret?: string;
  upgradedPasswordHash?: string | null;
  emitEvent?: (payload: { userId: number; method: string }) => void | Promise<void>;
}

export interface ResolveExternalAccountInput {
  provider: string;
  providerUserId: string;
  username: string;
  displayName: string;
  email?: string | null;
  avatarUrl?: string | null;
  defaultRole?: Role;
  allowSignUp?: boolean;
  linkToUserId?: number;
}

export interface ResolveExternalAccountResult {
  user: TableRow<"users">;
  created: boolean;
  linked: boolean;
}

function buildCleanUsername(base: string): string {
  return base.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "user";
}

function buildFallbackUsername(clean: string): string {
  const suffix = generateOpaqueToken(4)
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 6);
  return `${clean}_${suffix}`;
}

export async function issueUserSession(
  c: SessionIssueContext,
  db: D1Database,
  userRow: TableRow<"users">,
  opts: IssueUserSessionOptions,
): Promise<AuthTokenResponse> {
  const { mode, method, envSecret, preloadedSecret, upgradedPasswordHash, emitEvent } = opts;
  const sessionToken = generateOpaqueToken(32);
  const refreshToken = generateOpaqueToken(32);
  const sessionId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  const [tokenHash, refreshTokenHash] = await Promise.all([
    sha256Hex(sessionToken),
    sha256Hex(refreshToken),
  ]);

  await db.batch([
    prepInsert(db, "sessions", {
      id: sessionId,
      user_id: userRow.id,
      token_hash: tokenHash,
      refresh_token_hash: refreshTokenHash,
      mode,
      user_agent: c.req.header("User-Agent") ?? "",
      ip_address: c.req.header("CF-Connecting-IP") ?? "",
      expires_at: expiresAt,
      created_at: nowIso,
    }),
    ...(upgradedPasswordHash
      ? [
          prepUpdate(
            db,
            "users",
            { password_hash: upgradedPasswordHash, updated_at: nowIso },
            { id: userRow.id },
          ),
        ]
      : []),
  ]);

  const responseBody: AuthTokenResponse = {
    user: toUserDto(userRow),
  };

  if (mode === "cookie") {
    const isHttps = new URL(c.req.url).protocol === "https:";
    setCookie(c as Parameters<typeof setCookie>[0], SESSION_COOKIE_NAME, sessionToken, {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "Lax",
      maxAge: SESSION_TTL_SECONDS,
    });
  } else {
    const secret = await getOrCreateSigningSecret(db, envSecret ?? preloadedSecret, c.env.DB);
    const timing = c.get("timing") as
      | { time: <T>(name: string, fn: () => Promise<T>) => Promise<T> }
      | undefined;
    const sign = () =>
      signAccessToken({ sub: userRow.id, sid: sessionId }, secret, ACCESS_TOKEN_TTL_SECONDS);
    responseBody.accessToken = timing ? await timing.time("token_sign", sign) : await sign();
    responseBody.refreshToken = refreshToken;
    responseBody.expiresIn = ACCESS_TOKEN_TTL_SECONDS;
  }

  if (emitEvent) {
    await emitEvent({ userId: userRow.id, method });
  } else {
    const host = c.get("pluginHost") as ServerPluginHost | undefined;
    if (host) {
      await host.kernel.events.parallel("auth:after-login", { userId: userRow.id, method });
    }
  }

  return responseBody;
}

export async function resolveOrCreateExternalAccount(
  db: D1Database,
  input: ResolveExternalAccountInput,
): Promise<ResolveExternalAccountResult> {
  const existing = await db
    .prepare(
      "SELECT u.* FROM oauth_accounts oa INNER JOIN users u ON oa.user_id = u.id WHERE oa.provider = ? AND oa.provider_user_id = ? LIMIT 1",
    )
    .bind(input.provider, input.providerUserId)
    .first<TableRow<"users">>();

  const nowIso = new Date().toISOString();

  if (input.linkToUserId !== undefined) {
    if (existing) {
      if (existing.id !== input.linkToUserId) {
        throw AppError.raw(
          "CONFLICT",
          409,
          "This external account is already linked to another user",
        );
      }
      return { user: existing, created: false, linked: false };
    }

    const targetBatch = await db.batch([
      db.prepare("SELECT * FROM users WHERE id = ? LIMIT 1").bind(input.linkToUserId),
      db
        .prepare("SELECT id FROM oauth_accounts WHERE user_id = ? AND provider = ? LIMIT 1")
        .bind(input.linkToUserId, input.provider),
    ]);
    const targetUser = targetBatch[0]?.results?.[0] as TableRow<"users"> | undefined;
    if (!targetUser) {
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }
    if (targetUser.status !== "active") {
      throw new AppError("FORBIDDEN", 403, "auth.accountDisabled");
    }
    if (targetBatch[1]?.results?.[0]) {
      throw AppError.raw(
        "CONFLICT",
        409,
        `Another "${input.provider}" identity is already linked to your account`,
      );
    }

    await db
      .prepare(
        "INSERT INTO oauth_accounts (user_id, provider, provider_user_id, created_at) VALUES (?, ?, ?, ?)",
      )
      .bind(input.linkToUserId, input.provider, input.providerUserId, nowIso)
      .run();

    return { user: targetUser, created: false, linked: true };
  }

  if (existing) {
    if (existing.status !== "active") {
      throw new AppError("FORBIDDEN", 403, "auth.accountDisabled");
    }
    return { user: existing, created: false, linked: false };
  }

  if (input.allowSignUp === false) {
    throw AppError.raw("FORBIDDEN", 403, "Sign-up is disabled for this authentication provider");
  }

  const cleanUsername = buildCleanUsername(input.username);
  let username = cleanUsername;
  for (let attempt = 0; attempt < 5; attempt++) {
    const taken = await db
      .prepare("SELECT 1 AS exists_flag FROM users WHERE username = ? LIMIT 1")
      .bind(username)
      .first();
    if (!taken) break;
    username = buildFallbackUsername(cleanUsername);
  }

  const role: Role = input.defaultRole ?? "member";
  const displayName = input.displayName.trim() || username;
  const createdBatch = await db.batch([
    prepInsert(
      db,
      "users",
      {
        username,
        display_name: displayName,
        email: input.email ?? null,
        avatar_url: input.avatarUrl ?? null,
        role,
        status: "active",
        created_at: nowIso,
        updated_at: nowIso,
      },
      { returning: true },
    ),
    db
      .prepare(
        "INSERT INTO oauth_accounts (user_id, provider, provider_user_id, created_at) VALUES ((SELECT id FROM users WHERE username = ? LIMIT 1), ?, ?, ?)",
      )
      .bind(username, input.provider, input.providerUserId, nowIso),
  ]);

  const createdUser = createdBatch[0]?.results?.[0] as TableRow<"users"> | undefined;
  if (!createdUser) {
    throw new AppError("INTERNAL_ERROR", 500, "common.internalError");
  }

  return { user: createdUser, created: true, linked: true };
}

export async function unlinkExternalAccount(
  db: D1Database,
  userId: number,
  provider: string,
): Promise<{ ok: true }> {
  const batch = await db.batch([
    db.prepare("SELECT password_hash FROM users WHERE id = ? LIMIT 1").bind(userId),
    db.prepare("SELECT provider FROM oauth_accounts WHERE user_id = ?").bind(userId),
  ]);

  const userRow = batch[0]?.results?.[0] as { password_hash: string | null } | undefined;
  if (!userRow) {
    throw new AppError("NOT_FOUND", 404, "users.notFound");
  }

  const linkedRows = (batch[1]?.results ?? []) as Array<{ provider: string }>;
  const hasTarget = linkedRows.some((row) => row.provider === provider);
  if (!hasTarget) {
    throw AppError.raw("NOT_FOUND", 404, `Linked identity "${provider}" not found`);
  }

  if (!userRow.password_hash && linkedRows.length <= 1) {
    throw AppError.raw(
      "BAD_REQUEST",
      400,
      "Cannot unlink your only sign-in method without a password set",
    );
  }

  await db
    .prepare("DELETE FROM oauth_accounts WHERE user_id = ? AND provider = ?")
    .bind(userId, provider)
    .run();

  return { ok: true };
}
