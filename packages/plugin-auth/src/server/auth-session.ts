import type { AuthTokenResponse } from "@openrin/contracts";
import type { TableRow } from "@openrin/db";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  issueUserSession,
  SESSION_TTL_SECONDS,
  type SessionIssueContext,
} from "@openrin/server/auth";
import { hashPassword, needsPasswordRehash } from "@openrin/server/crypto";

export { ACCESS_TOKEN_TTL_SECONDS, SESSION_TTL_SECONDS };

export interface SecretRow {
  value_json: string;
}

export function parseStoredSecret(row: SecretRow | undefined): string | undefined {
  if (!row?.value_json) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(row.value_json);
    return typeof parsed === "string" && parsed.length >= 16 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function issueLoginSession(opts: {
  c: SessionIssueContext;
  db: D1Database;
  userRow: TableRow<"users">;
  password: string;
  mode: "cookie" | "token";
  envSecret: string | undefined;
  preloadedSecret: string | undefined;
}): Promise<AuthTokenResponse> {
  const { c, db, userRow, password, mode, envSecret, preloadedSecret } = opts;
  const upgradedPasswordHash =
    userRow.password_hash && needsPasswordRehash(userRow.password_hash)
      ? await hashPassword(password)
      : null;

  return issueUserSession(c, db, userRow, {
    mode,
    method: "password",
    envSecret,
    preloadedSecret,
    upgradedPasswordHash,
  });
}
