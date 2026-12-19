import {
  apiRequest,
  cachedGet,
  mutateJson,
  patchCacheByPrefix,
  peekCache,
} from "@openrin/admin-runtime";
import type {
  AuthMethodsResponse,
  BatchTokensInput,
  BatchTokensResponse,
  CreatePatInput,
  CreatePatResponse,
  CreateUserInput,
  LinkedIdentitiesResponse,
  PatDTO,
  RolesListResponse,
  UpdateUserInput,
  UserDTO,
  UsersListResponse,
} from "@openrin/contracts";

export function fetchAuthMethods(): Promise<AuthMethodsResponse> {
  return apiRequest<AuthMethodsResponse>("/api/v1/auth/methods");
}

export function peekAuthRoles(): RolesListResponse | undefined {
  return peekCache<RolesListResponse>("/api/v1/auth/roles");
}

export function fetchAuthRoles(force = false): Promise<RolesListResponse> {
  return cachedGet<RolesListResponse>("/api/v1/auth/roles", force);
}

export function fetchAuthIdentities(): Promise<LinkedIdentitiesResponse> {
  return apiRequest<LinkedIdentitiesResponse>("/api/v1/auth/identities");
}

export function unlinkAuthIdentity(provider: string): Promise<{ ok: boolean }> {
  return mutateJson<{ ok: boolean }>(
    "DELETE",
    `/api/v1/auth/identities/${encodeURIComponent(provider)}`,
  );
}

export const authPluginApi = {
  fetchAuthMethods,
  peekAuthRoles,
  fetchAuthRoles,
  fetchAuthIdentities,
  unlinkAuthIdentity,

  peekUsers(limit = 20, offset = 0): UsersListResponse | undefined {
    return peekCache<UsersListResponse>(`/api/v1/users?limit=${limit}&offset=${offset}`);
  },

  listUsers(limit = 20, offset = 0, force = false): Promise<UsersListResponse> {
    return cachedGet(`/api/v1/users?limit=${limit}&offset=${offset}`, force);
  },

  async createUser(input: CreateUserInput): Promise<{ user: UserDTO }> {
    const res = await mutateJson<{ user: UserDTO }>("POST", "/api/v1/users", input);
    patchCacheByPrefix<UsersListResponse>("/api/v1/users", (prev) => ({
      ...prev,
      items: [res.user, ...prev.items],
      total: (prev.total ?? prev.items.length) + 1,
    }));
    return res;
  },

  async updateUser(id: number, input: UpdateUserInput): Promise<{ user: UserDTO }> {
    const res = await mutateJson<{ user: UserDTO }>("PATCH", `/api/v1/users/${id}`, input);
    patchCacheByPrefix<UsersListResponse>("/api/v1/users", (prev) => ({
      ...prev,
      items: prev.items.map((u) => (u.id === id ? res.user : u)),
    }));
    return res;
  },

  async deleteUser(id: number): Promise<{ ok: boolean }> {
    const res = await mutateJson<{ ok: boolean }>("DELETE", `/api/v1/users/${id}`);
    patchCacheByPrefix<UsersListResponse>("/api/v1/users", (prev) => ({
      ...prev,
      items: prev.items.filter((u) => u.id !== id),
      total: Math.max(0, (prev.total ?? prev.items.length) - 1),
    }));
    return res;
  },

  peekTokens(limit = 20, offset = 0): { items: PatDTO[]; total?: number } | undefined {
    return peekCache<{ items: PatDTO[]; total?: number }>(
      `/api/v1/tokens?limit=${limit}&offset=${offset}`,
    );
  },

  listTokens(limit = 20, offset = 0, force = false): Promise<{ items: PatDTO[]; total?: number }> {
    return cachedGet(`/api/v1/tokens?limit=${limit}&offset=${offset}`, force);
  },

  async createToken(input: CreatePatInput): Promise<CreatePatResponse> {
    const res = await mutateJson<CreatePatResponse>("POST", "/api/v1/tokens", input);
    patchCacheByPrefix<{ items: PatDTO[]; total?: number }>("/api/v1/tokens", (prev) => ({
      items: [res.pat, ...prev.items.filter((item) => item.id !== res.pat.id)],
      total: (prev.total ?? prev.items.length) + 1,
    }));
    return res;
  },

  async deleteToken(id: number): Promise<{ ok: boolean }> {
    const res = await mutateJson<{ ok: boolean }>("DELETE", `/api/v1/tokens/${id}`);
    patchCacheByPrefix<{ items: PatDTO[]; total?: number }>("/api/v1/tokens", (prev) => ({
      items: prev.items.filter((t) => t.id !== id),
      total: Math.max(0, (prev.total ?? prev.items.length) - 1),
    }));
    return res;
  },

  async batchTokens(input: BatchTokensInput): Promise<BatchTokensResponse> {
    const res = await mutateJson<BatchTokensResponse>("POST", "/api/v1/tokens/batch", input);
    const removed = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    patchCacheByPrefix<{ items: PatDTO[]; total?: number }>("/api/v1/tokens", (prev) => ({
      items: prev.items.filter((t) => !removed.has(t.id)),
      total: Math.max(0, (prev.total ?? prev.items.length) - res.affectedCount),
    }));
    return res;
  },
};
