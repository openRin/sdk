import { describe, expect, test } from "bun:test";
import {
  getRole,
  getRolePermissions,
  hasPermission,
  isRegisteredRole,
  listRoles,
  registerRole,
  registerRolePermissions,
} from "../rbac.ts";

describe("dynamic RBAC role registry", () => {
  test("pre-seeds built-in roles and resolves built-in permissions", () => {
    expect(isRegisteredRole("admin")).toBe(true);
    expect(isRegisteredRole("author")).toBe(true);
    expect(isRegisteredRole("member")).toBe(true);
    expect(isRegisteredRole("nonexistent")).toBe(false);

    const builtins = listRoles().filter((r) => r.builtin);
    expect(builtins.map((r) => r.id)).toEqual(["admin", "author", "member"]);
    expect(hasPermission("admin", "users:manage")).toBe(true);
    expect(hasPermission("author", "media:upload")).toBe(true);
    expect(hasPermission("author", "users:manage")).toBe(false);
    expect(hasPermission("member", "media:upload")).toBe(false);
    expect(hasPermission("unregistered_role", "media:upload")).toBe(false);
  });

  test("registerRole supports custom roles, inheritance, ordering, and clean disposal", () => {
    const disposeModerator = registerRole({
      id: "moderator",
      name: "Moderator",
      description: "Can moderate comments and author content",
      i18n: { "zh-CN": { name: "版主" } },
      inherits: "author",
      permissions: ["comments:moderate", "posts:edit:own"],
      order: 25,
    });

    try {
      expect(isRegisteredRole("moderator")).toBe(true);
      const role = getRole("moderator");
      expect(role).toBeDefined();
      expect(role?.builtin).toBe(false);
      expect(role?.name).toBe("Moderator");
      expect(role?.i18n?.["zh-CN"]?.name).toBe("版主");
      expect(role?.permissions).toContain("comments:moderate");
      expect(role?.permissions).toContain("media:upload");

      expect(hasPermission("moderator", "media:upload")).toBe(true);
      expect(hasPermission("moderator", "comments:moderate")).toBe(true);
      expect(hasPermission("moderator", "posts:edit:own", { isOwner: true })).toBe(true);
      expect(hasPermission("moderator", "posts:edit:own", { isOwner: false })).toBe(false);
      expect(hasPermission("moderator", "users:manage")).toBe(false);

      const ids = listRoles().map((r) => r.id);
      expect(ids.indexOf("author")).toBeLessThan(ids.indexOf("moderator"));
      expect(ids.indexOf("moderator")).toBeLessThan(ids.indexOf("member"));
    } finally {
      disposeModerator();
    }

    expect(isRegisteredRole("moderator")).toBe(false);
    expect(getRole("moderator")).toBeUndefined();
    expect(hasPermission("moderator", "comments:moderate")).toBe(false);
  });

  test("registerRolePermissions works before and after registerRole and supports disposer", () => {
    // Grant to a custom role BEFORE it is registered
    const disposeGrantBefore = registerRolePermissions({
      editor: ["entries:publish"],
      author: ["entries:create"],
    });
    const disposeEditor = registerRole({
      id: "editor",
      name: "Editor",
      inherits: "author",
      permissions: ["entries:edit:any"],
    });
    const disposeGrantAfter = registerRolePermissions({
      editor: ["entries:archive"],
    });

    try {
      const perms = getRolePermissions("editor");
      expect(perms).toContain("media:upload");
      expect(perms).toContain("entries:create");
      expect(perms).toContain("entries:publish");
      expect(perms).toContain("entries:edit:any");
      expect(perms).toContain("entries:archive");
      // `:any` satisfies `:own` even when isOwner is false
      expect(hasPermission("editor", "entries:edit:own", { isOwner: false })).toBe(true);

      disposeGrantAfter();
      expect(hasPermission("editor", "entries:archive")).toBe(false);
      expect(hasPermission("editor", "entries:publish")).toBe(true);
    } finally {
      disposeEditor();
      disposeGrantBefore();
      disposeGrantAfter();
    }
  });

  test("guards against inheritance cycles and rejects invalid or built-in role ids", () => {
    expect(() => registerRole({ id: "admin", name: "Fake Admin", permissions: [] })).toThrow();
    expect(() => registerRole({ id: "Bad Role!", name: "Invalid", permissions: [] })).toThrow();

    const disposeA = registerRole({
      id: "cycle_a",
      name: "Cycle A",
      inherits: "cycle_b",
      permissions: ["perm:a"],
    });
    const disposeB = registerRole({
      id: "cycle_b",
      name: "Cycle B",
      inherits: "cycle_a",
      permissions: ["perm:b"],
    });

    try {
      expect(hasPermission("cycle_a", "perm:a")).toBe(true);
      expect(hasPermission("cycle_a", "perm:b")).toBe(true);
      expect(hasPermission("cycle_a", "perm:c")).toBe(false);
    } finally {
      disposeA();
      disposeB();
    }
  });
});
