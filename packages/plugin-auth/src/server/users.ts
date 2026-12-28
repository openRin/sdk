import {
  CreateUserSchema,
  type InferOutput,
  UpdateUserSchema,
  type UsersListResponse,
} from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  isRegisteredRole,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { findMany, prepUpdate, type TableRow } from "@openrin/db";
import type { AuthService } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { invalidateAuthCache, requirePermission } from "@openrin/server/auth";
import { hashPassword } from "@openrin/server/crypto";
import { AppError, type ServerErrorKey, validateJson } from "@openrin/server/errors";
import { parseIdParam, toUserDto } from "@openrin/server/utils";
import { sanitizeUserAvatarUrl } from "./avatar-url.ts";

interface UserWithAdminCountRow extends TableRow<"users"> {
  active_admins: number;
}

interface DeleteUserDiagnosticRow {
  role: string;
  status: string;
  active_admins: number;
}

export function createUserRoutes(providedAuthService?: AuthService) {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("users:manage"));

  const checkRoleRegistered = (
    role: string,
    c: { get: (key: "pluginHost") => ServerEnv["Variables"]["pluginHost"] },
  ): void => {
    const authService = providedAuthService ?? c.get("pluginHost")?.kernel.service("auth");
    const valid = authService ? authService.isRegisteredRole(role) : isRegisteredRole(role);
    if (!valid) {
      throw AppError.raw("VALIDATION_ERROR", 400, `Role "${role}" is not registered`);
    }
  };

  app.get("/", async (c) => {
    const db = c.get("db");
    const limitParam = c.req.query("limit");
    const offsetParam = c.req.query("offset");
    const hasPagination = limitParam !== undefined || offsetParam !== undefined;
    if (!hasPagination) {
      const rows = await findMany(db, "users", { orderBy: "id ASC" });
      const body: UsersListResponse = { items: rows.map(toUserDto), total: rows.length };
      return c.json(body);
    }
    const rawLimit = Number.parseInt(limitParam ?? "20", 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 20;
    const rawOffset = Number.parseInt(offsetParam ?? "0", 10);
    const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
    const [countRes, listRes] = await db.batch([
      db.prepare("SELECT COUNT(*) AS total FROM users"),
      db.prepare("SELECT * FROM users ORDER BY id ASC LIMIT ? OFFSET ?").bind(limit, offset),
    ]);
    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    const rows = (listRes?.results ?? []) as TableRow<"users">[];
    const body: UsersListResponse = { items: rows.map(toUserDto), total };
    return c.json(body);
  });

  app.post("/", validateJson(CreateUserSchema, "users.invalidCreatePayload"), async (c) => {
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof CreateUserSchema>>("json");
    checkRoleRegistered(input.role, c);

    let avatarUrl: string | null = null;
    if (input.avatarUrl !== undefined && input.avatarUrl !== null) {
      const trimmedAvatar = input.avatarUrl.trim();
      if (trimmedAvatar) {
        const safeAvatar = sanitizeUserAvatarUrl(trimmedAvatar);
        if (!safeAvatar) {
          throw new AppError("VALIDATION_ERROR", 400, "users.invalidAvatarUrl");
        }
        avatarUrl = safeAvatar;
      }
    }

    const nowIso = new Date().toISOString();
    const passwordHash = await hashPassword(input.password);
    const createdResult = await db
      .prepare(
        "INSERT INTO users (username, display_name, email, avatar_url, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING RETURNING *",
      )
      .bind(
        input.username,
        input.displayName || input.username,
        input.email ?? null,
        avatarUrl,
        passwordHash,
        input.role,
        "active",
        nowIso,
        nowIso,
      )
      .all<TableRow<"users">>();

    const created = createdResult.results?.[0];
    if (!created) {
      throw new AppError("CONFLICT", 409, "users.usernameExists", {
        params: { username: input.username },
      });
    }

    const host = c.get("pluginHost");
    if (host) {
      await host.kernel.events.parallel("user:after-create", {
        userId: created.id,
        role: created.role,
      });
    }

    return c.json({ user: toUserDto(created) }, 201);
  });

  app.patch("/:id", validateJson(UpdateUserSchema, "users.invalidUpdatePayload"), async (c) => {
    const id = parseIdParam(c, "id", "users.invalidId");
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpdateUserSchema>>("json");
    if (input.role !== undefined) {
      checkRoleRegistered(input.role, c);
    }

    let nextAvatarUrl: string | null | undefined;
    if (input.avatarUrl !== undefined) {
      const trimmedAvatar = input.avatarUrl?.trim() ?? "";
      if (!trimmedAvatar) {
        nextAvatarUrl = null;
      } else {
        const safeAvatar = sanitizeUserAvatarUrl(trimmedAvatar);
        if (!safeAvatar) {
          throw new AppError("VALIDATION_ERROR", 400, "users.invalidAvatarUrl");
        }
        nextAvatarUrl = safeAvatar;
      }
    }

    const needPreRead =
      input.role !== undefined ||
      input.status !== undefined ||
      input.displayName !== undefined ||
      input.avatarUrl !== undefined;

    let target: UserWithAdminCountRow | undefined;
    if (needPreRead) {
      const targetResult = await db
        .prepare(
          "SELECT *, (SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active') AS active_admins FROM users WHERE id = ? LIMIT 1",
        )
        .bind(id)
        .all<UserWithAdminCountRow>();
      target = targetResult.results?.[0];
      if (!target) {
        throw new AppError("NOT_FOUND", 404, "users.notFound");
      }

      const nextRole = input.role ?? target.role;
      const nextStatus = input.status ?? target.status;
      if (
        target.role === "admin" &&
        target.status === "active" &&
        (nextRole !== "admin" || nextStatus !== "active") &&
        Number(target.active_admins ?? 0) <= 1
      ) {
        throw new AppError("BAD_REQUEST", 400, "users.cannotDowngradeLastAdmin");
      }
    }

    const nowIso = new Date().toISOString();
    const shouldBumpEpoch = Boolean(
      target &&
        ((input.displayName !== undefined && input.displayName !== target.display_name) ||
          (input.avatarUrl !== undefined && nextAvatarUrl !== target.avatar_url)),
    );
    const passwordHash =
      input.password !== undefined ? await hashPassword(input.password) : undefined;

    const batchResults = await db.batch([
      prepUpdate(
        db,
        "users",
        {
          updated_at: nowIso,
          display_name: input.displayName,
          email: input.email === "" ? null : input.email,
          avatar_url: nextAvatarUrl,
          role: input.role,
          status: input.status,
          password_hash: passwordHash,
        },
        { id },
        { returning: true },
      ),
      ...(shouldBumpEpoch ? [prepareCacheEpochBumpStatement(db, nowIso)] : []),
    ]);

    const updated = batchResults[0]?.results?.[0] as TableRow<"users"> | undefined;
    if (!updated) {
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }
    invalidateAuthCache(c.env.DB);
    if (target && input.role !== undefined && input.role !== target.role) {
      const host = c.get("pluginHost");
      if (host) {
        await host.kernel.events.parallel("user:after-role-change", {
          userId: updated.id,
          role: updated.role,
        });
      }
    }

    const cacheEpoch = shouldBumpEpoch
      ? parseCacheEpochFromBatchResult(batchResults[1])
      : undefined;

    return c.json({ user: toUserDto(updated), cacheEpoch });
  });

  app.delete("/:id", async (c) => {
    const actor = c.get("user")!;
    const id = parseIdParam(c, "id", "users.invalidId");

    if (actor.id === id) {
      throw new AppError("BAD_REQUEST", 400, "users.cannotDeleteSelf");
    }

    const db = c.get("db");
    const targetRes = await db
      .prepare(
        "SELECT u.role, u.status, (SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active') AS active_admins FROM users u WHERE u.id = ? LIMIT 1",
      )
      .bind(id)
      .all<DeleteUserDiagnosticRow>();
    const target = targetRes.results?.[0];
    if (!target) {
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }
    if (
      target.role === "admin" &&
      target.status === "active" &&
      Number(target.active_admins ?? 0) <= 1
    ) {
      throw new AppError("BAD_REQUEST", 400, "users.cannotDeleteLastAdmin");
    }

    const host = c.get("pluginHost");
    if (host) {
      const block = await host.kernel.events.bail("user:before-delete", {
        userId: id,
        db: c.get("rawDb"),
      });
      if (block && typeof block === "object" && "blocked" in block && block.blocked) {
        const rawMsgKey = (block as Record<string, unknown>).messageKey;
        if (typeof rawMsgKey === "string" && rawMsgKey.length > 0) {
          throw new AppError("CONFLICT", 409, rawMsgKey as ServerErrorKey);
        }
        throw new AppError("CONFLICT", 409, "users.cannotDeleteOwner");
      }
    }

    const deletedResult = await db
      .prepare(
        "DELETE FROM users WHERE id = ? AND NOT (role = 'admin' AND status = 'active' AND (SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active') <= 1) RETURNING id",
      )
      .bind(id)
      .all<{ id: number }>();

    if (!deletedResult.results?.[0]?.id) {
      const diagResult = await db
        .prepare(
          "SELECT u.role, u.status, (SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active') AS active_admins FROM users u WHERE u.id = ? LIMIT 1",
        )
        .bind(id)
        .all<DeleteUserDiagnosticRow>();
      const diag = diagResult.results?.[0];
      if (!diag) {
        throw new AppError("NOT_FOUND", 404, "users.notFound");
      }
      if (
        diag.role === "admin" &&
        diag.status === "active" &&
        Number(diag.active_admins ?? 0) <= 1
      ) {
        throw new AppError("BAD_REQUEST", 400, "users.cannotDeleteLastAdmin");
      }
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }

    invalidateAuthCache(c.env.DB);
    return c.json({ ok: true });
  });

  return app;
}
