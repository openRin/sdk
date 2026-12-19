import {
  type BuiltinRole,
  type LocalizedMetaMap,
  type Permission,
  ROLE_ID_REGEX,
  ROLE_PERMISSIONS,
  type Role,
  type RoleDTO,
} from "@openrin/contracts";

export interface RoleRegistration {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly i18n?: LocalizedMetaMap;
  readonly permissions: readonly Permission[];
  readonly inherits?: Role;
  readonly order?: number;
}

interface InternalRoleEntry {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly i18n?: LocalizedMetaMap;
  readonly permissions: readonly Permission[];
  readonly inherits?: Role;
  readonly builtin: boolean;
  readonly order: number;
}

const BUILTIN_ROLES: ReadonlyMap<string, InternalRoleEntry> = new Map<
  BuiltinRole,
  InternalRoleEntry
>([
  [
    "admin",
    {
      id: "admin",
      name: "Administrator",
      description: "Full access to site settings, users, plugins, and content",
      i18n: {
        "zh-CN": { name: "管理员", description: "拥有站点设置、用户、插件与内容的完整管理权限" },
        "zh-TW": { name: "管理員", description: "擁有站點設定、使用者、外掛與內容的完整管理權限" },
        ja: {
          name: "管理者",
          description: "サイト設定、ユーザー、プラグイン、コンテンツの完全な権限",
        },
      },
      permissions: ROLE_PERMISSIONS.admin,
      builtin: true,
      order: 10,
    },
  ],
  [
    "author",
    {
      id: "author",
      name: "Author",
      description: "Can create and edit own posts and moments, upload media, and view analytics",
      i18n: {
        "zh-CN": {
          name: "作者",
          description: "可创建和编辑自己的文章与动态、上传媒体并查看数据统计",
        },
        "zh-TW": {
          name: "作者",
          description: "可建立和編輯自己的文章與動態、上傳媒體並檢視數據統計",
        },
        ja: {
          name: "著者",
          description: "自身の記事・つぶやきの作成・編集、メディアアップロード、分析閲覧が可能",
        },
      },
      permissions: ROLE_PERMISSIONS.author,
      builtin: true,
      order: 20,
    },
  ],
  [
    "member",
    {
      id: "member",
      name: "User",
      description: "Can sign in to read and comment only; no access to the admin panel",
      i18n: {
        "zh-CN": {
          name: "普通用户",
          description: "仅可登录阅读与发表评论，无法进入管理后台",
        },
        "zh-TW": {
          name: "一般使用者",
          description: "僅可登入閱讀與發表評論，無法進入管理後台",
        },
        ja: {
          name: "一般ユーザー",
          description: "ログインして閲覧とコメントのみ可能（管理画面へのアクセス不可）",
        },
      },
      permissions: ROLE_PERMISSIONS.member,
      builtin: true,
      order: 30,
    },
  ],
]);

const customRoles = new Map<string, InternalRoleEntry>();
const rolePermissionGrants = new Set<Readonly<Record<string, readonly Permission[]>>>();

function getRoleEntry(id: string): InternalRoleEntry | undefined {
  return BUILTIN_ROLES.get(id) ?? customRoles.get(id);
}

export function registerRole(def: RoleRegistration): () => void {
  const id = def.id.trim();
  if (!ROLE_ID_REGEX.test(id)) {
    throw new Error(`Invalid role id "${def.id}": must match ${ROLE_ID_REGEX.source}`);
  }
  if (BUILTIN_ROLES.has(id)) {
    throw new Error(`Cannot overwrite built-in role "${id}"`);
  }
  const entry: InternalRoleEntry = {
    id,
    name: def.name.trim() || id,
    description: def.description,
    i18n: def.i18n,
    permissions: [...def.permissions],
    inherits: def.inherits,
    builtin: false,
    order: def.order ?? 100,
  };
  customRoles.set(id, entry);
  return () => {
    if (customRoles.get(id) === entry) {
      customRoles.delete(id);
    }
  };
}

export function registerRolePermissions(
  grants: Partial<Record<Role, readonly Permission[]>>,
): () => void {
  const normalized: Record<string, readonly Permission[]> = {};
  for (const [role, list] of Object.entries(grants)) {
    if (!list || list.length === 0) continue;
    normalized[role] = [...list];
  }
  rolePermissionGrants.add(normalized);
  return () => {
    rolePermissionGrants.delete(normalized);
  };
}

export function isRegisteredRole(id: string): boolean {
  return BUILTIN_ROLES.has(id) || customRoles.has(id);
}

function resolveRolePermissionSet(role: Role): Set<Permission> {
  const perms = new Set<Permission>();
  if (!isRegisteredRole(role)) {
    return perms;
  }
  const visited = new Set<string>();
  let currentId: string | undefined = role;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const entry = getRoleEntry(currentId);
    if (!entry) break;
    for (const perm of entry.permissions) {
      perms.add(perm);
    }
    for (const grant of rolePermissionGrants) {
      const extra = grant[currentId];
      if (extra) {
        for (const perm of extra) {
          perms.add(perm);
        }
      }
    }
    currentId = entry.inherits;
  }
  return perms;
}

export function getRolePermissions(role: Role): readonly Permission[] {
  return [...resolveRolePermissionSet(role)];
}

function toRoleDto(entry: InternalRoleEntry): RoleDTO {
  return {
    id: entry.id,
    name: entry.name,
    ...(entry.description !== undefined ? { description: entry.description } : {}),
    ...(entry.i18n !== undefined ? { i18n: entry.i18n } : {}),
    permissions: getRolePermissions(entry.id as Role),
    builtin: entry.builtin,
    order: entry.order,
  };
}

export function getRole(id: string): RoleDTO | undefined {
  const entry = getRoleEntry(id);
  return entry ? toRoleDto(entry) : undefined;
}

export function listRoles(): readonly RoleDTO[] {
  const entries = [...BUILTIN_ROLES.values(), ...customRoles.values()];
  entries.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return entries.map(toRoleDto);
}

export function isAdmin(role: Role): boolean {
  return role === "admin";
}

export function hasPermission(
  role: Role,
  permission: Permission,
  options?: { isOwner?: boolean },
): boolean {
  if (!isRegisteredRole(role)) {
    return false;
  }

  const perms = resolveRolePermissionSet(role);
  if (permission.endsWith(":own")) {
    const anyPermission = `${permission.slice(0, -4)}:any` as Permission;
    if (perms.has(anyPermission)) {
      return true;
    }
    return perms.has(permission) && (options?.isOwner ?? true);
  }

  return perms.has(permission);
}
