import type { Permission } from "@openrin/contracts";
import type { Disposer, PluginDefinition } from "./types.ts";

export type AdminSlotName =
  | "dashboard:widgets"
  | "editor:toolbar"
  | "editor:sidebar"
  | "editor:actions"
  | "editor:meta"
  | "settings:tabs"
  | "settings:sections"
  | "header:actions"
  | "sidebar:footer"
  | "shell:notices"
  | "root:overlay"
  | "tasks:cache-panel"
  | "login:methods"
  | "profile:sections"
  | (string & {});

// biome-ignore lint/suspicious/noEmptyInterface: augmented by admin-runtime and downstream apps
export interface AdminI18nKeyRegistry {}

export type AdminNavLabelKey = keyof AdminI18nKeyRegistry extends never
  ? string
  : keyof AdminI18nKeyRegistry & string;

export interface AdminNavItemDefinition {
  readonly id: string;
  readonly to: string;
  readonly label?: string;
  readonly labelKey?: AdminNavLabelKey;
  readonly icon: unknown;
  readonly section?: "overview" | "content" | "appearance" | "system" | (string & {});
  readonly order?: number;
  readonly adminOnly?: boolean;
  readonly permission?: Permission;
  readonly anyPermissions?: readonly Permission[];
  readonly featureId?: string;
  /** Whether to show plugin provenance badge in the admin sidebar (defaults to `true` for non-core plugins). */
  readonly showProvenance?: boolean;
}

export interface AdminRouteDefinition {
  readonly name: string;
  readonly path: string;
  readonly component: unknown;
  readonly meta?: {
    readonly titleKey?: AdminNavLabelKey;
    readonly permission?: Permission;
    readonly anyPermissions?: readonly Permission[];
    readonly [key: string]: unknown;
  };
}

export type AdminSettingsGroup = "general" | "content" | "security" | "performance" | "extensions";

export interface AdminSlotDefinition {
  readonly id: string;
  readonly component: unknown;
  readonly order?: number;
  readonly titleKey?: string;
  readonly group?: AdminSettingsGroup;
  readonly keywords?: readonly string[];
}

export type AdminLocaleLoader = (
  locale: string,
  // biome-ignore lint/suspicious/noConfusingVoidType: allow void-returning async loaders
) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;

export interface AdminRegistryService {
  readonly locale: { readonly value: string };
  addNavItem(item: AdminNavItemDefinition): Disposer;
  addRoute(route: AdminRouteDefinition): Disposer;
  addRootRoute(route: AdminRouteDefinition): Disposer;
  addSlot(slot: AdminSlotName, def: AdminSlotDefinition): Disposer;
  addMessages(locale: string, messages: Record<string, unknown>): Disposer;
  addLocaleLoader(loader: AdminLocaleLoader): Disposer;
}

declare module "./types.ts" {
  interface Services {
    admin: AdminRegistryService;
  }

  interface Events {
    "admin:refresh-notices": (payload: {
      readonly isAdmin: boolean;
      readonly force: boolean;
    }) => void | Promise<void>;
  }
}

export interface AdminPluginDefinition<TConfig = Record<string, unknown>>
  extends PluginDefinition<TConfig> {
  readonly id: string;
}

export function defineAdminPlugin<TConfig = Record<string, unknown>>(
  def: AdminPluginDefinition<TConfig>,
): AdminPluginDefinition<TConfig> {
  return def;
}
