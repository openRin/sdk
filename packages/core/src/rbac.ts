import { type Permission, ROLE_PERMISSIONS, type Role } from "@openrin/contracts";

export function isAdmin(role: Role): boolean {
  return role === "admin";
}

export function hasPermission(
  role: Role,
  permission: Permission,
  options?: { isOwner?: boolean },
): boolean {
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) {
    return false;
  }

  if (permission.endsWith(":own")) {
    const anyPermission = `${permission.slice(0, -4)}:any` as Permission;
    if (perms.includes(anyPermission)) {
      return true;
    }
    return perms.includes(permission) && (options?.isOwner ?? true);
  }

  return perms.includes(permission);
}
