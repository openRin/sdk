import type { LocalizedMetaMap } from "../i18n/localized-meta.ts";
import * as v from "../validate.ts";

export const ROLES = ["admin", "author", "member"] as const;
export type BuiltinRole = (typeof ROLES)[number];
export type Role = BuiltinRole | (string & {});

export const ROLE_ID_REGEX = /^[a-z][a-z0-9_-]{1,31}$/;
export const RoleSchema = v.pipe(v.string(), v.trim(), v.regex(ROLE_ID_REGEX));

export type PlatformPermission = "site:manage" | "users:manage" | "modules:manage" | "media:upload";

export type Permission = PlatformPermission | (string & {});

export const ROLE_PERMISSIONS: Record<BuiltinRole, readonly Permission[]> = {
  admin: ["site:manage", "users:manage", "modules:manage", "media:upload"],
  author: ["media:upload"],
  member: [],
};

export interface RoleDTO {
  id: string;
  name: string;
  description?: string;
  i18n?: LocalizedMetaMap;
  permissions: readonly Permission[];
  builtin: boolean;
  order: number;
}

export interface RolesListResponse {
  items: RoleDTO[];
}
