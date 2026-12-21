import type { Permission, UserDTO } from "@openrin/contracts";
import { reactive } from "vue";
import { coreApi } from "./core-api.ts";
import { clearTasksState } from "./tasks.ts";

export const sessionState = reactive({
  initialized: null as boolean | null,
  user: null as UserDTO | null,
  permissions: [] as readonly Permission[],
  userChecked: false,
});

let setupInFlight: Promise<boolean> | null = null;
let userInFlight: Promise<UserDTO | null> | null = null;

export async function ensureSetupStatus(force = false): Promise<boolean> {
  if (!force && sessionState.initialized === true) {
    return true;
  }
  if (setupInFlight && !force) {
    return setupInFlight;
  }
  setupInFlight = coreApi
    .getSetupStatus()
    .then((status) => {
      sessionState.initialized = status.initialized;
      return status.initialized;
    })
    .finally(() => {
      setupInFlight = null;
    });
  return setupInFlight;
}

export async function ensureCurrentUser(force = false): Promise<UserDTO | null> {
  if (!force && sessionState.userChecked) {
    return sessionState.user;
  }
  if (userInFlight && !force) {
    return userInFlight;
  }
  userInFlight = coreApi
    .getMe()
    .then((res) => {
      sessionState.user = res.user;
      sessionState.permissions = res.permissions ?? [];
      sessionState.userChecked = true;
      return res.user;
    })
    .catch(() => {
      sessionState.user = null;
      sessionState.permissions = [];
      sessionState.userChecked = false;
      return null;
    })
    .finally(() => {
      userInFlight = null;
    });
  return userInFlight;
}

export function setSessionUser(user: UserDTO | null, permissions?: readonly Permission[]): void {
  const previousUserId = sessionState.user?.id;
  sessionState.user = user;
  if (user === null) {
    sessionState.permissions = [];
    sessionState.userChecked = false;
    return;
  }
  if (permissions !== undefined) {
    sessionState.permissions = permissions;
  } else if (previousUserId !== user.id) {
    sessionState.permissions = [];
  }
  sessionState.userChecked = true;
}

export function hasAdminPermission(permission: Permission): boolean {
  if (!sessionState.user) return false;
  if (sessionState.user.role === "admin") return true;
  return sessionState.permissions.includes(permission);
}

export function hasAnyAdminPermission(permissions: readonly Permission[]): boolean {
  if (!sessionState.user) return false;
  if (sessionState.user.role === "admin") return true;
  return permissions.some((permission) => sessionState.permissions.includes(permission));
}

export function markInitialized(): void {
  sessionState.initialized = true;
}

export function clearSession(): void {
  sessionState.user = null;
  sessionState.permissions = [];
  sessionState.userChecked = false;
  setupInFlight = null;
  userInFlight = null;
  clearTasksState();
}
