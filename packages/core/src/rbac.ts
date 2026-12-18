import { type Permission, ROLE_PERMISSIONS, type Role } from "@openrin/contracts";

const extraRolePermissions: Record<Role, Set<string>> = {
  admin: new Set(),
  author: new Set(),
  member: new Set(),
};

export function registerRolePermissions(
  grants: Partial<Record<Role, readonly Permission[]>>,
): void {
  for (const role of ["admin", "author", "member"] as const) {
    const list = grants[role];
    if (!list) continue;
    for (const perm of list) {
      extraRolePermissions[role].add(perm);
    }
  }
}

export function isAdmin(role: Role): boolean {
  return role === "admin";
}

function roleHas(role: Role, perm: Permission): boolean {
  const base = ROLE_PERMISSIONS[role];
  if (base?.includes(perm)) return true;
  return extraRolePermissions[role]?.has(perm) ?? false;
}

export function hasPermission(
  role: Role,
  permission: Permission,
  options?: { isOwner?: boolean },
): boolean {
  if (!ROLE_PERMISSIONS[role]) {
    return false;
  }

  if (permission.endsWith(":own")) {
    const anyPermission = `${permission.slice(0, -4)}:any` as Permission;
    if (roleHas(role, anyPermission)) {
      return true;
    }
    return roleHas(role, permission) && (options?.isOwner ?? true);
  }

  return roleHas(role, permission);
}
