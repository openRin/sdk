import * as v from "../validate.ts";

export const ROLES = ["admin", "author", "member"] as const;
export type Role = (typeof ROLES)[number];

export const RoleSchema = v.picklist(ROLES);

export type PlatformPermission = "site:manage" | "users:manage" | "modules:manage" | "media:upload";

export type Permission = PlatformPermission | (string & {});

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: ["site:manage", "users:manage", "modules:manage", "media:upload"],
  author: ["media:upload"],
  member: [],
};
