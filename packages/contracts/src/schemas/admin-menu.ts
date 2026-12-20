import type { SupportedLocale } from "../i18n/locale-constants.ts";

export const MAX_ADMIN_MENU_ITEMS = 80;
export const MAX_ADMIN_MENU_GROUP_CHILDREN = 30;
export const LOCKED_ADMIN_MENU_ITEM_IDS = ["settings"] as const;

export interface AdminMenuLeafItemConfig {
  id: string;
  kind: "item";
  visible: boolean;
}

export interface AdminMenuGroupItemConfig {
  id: string;
  kind: "group";
  label?: string;
  labels?: Partial<Record<SupportedLocale, string>>;
  visible: boolean;
  collapsed?: boolean;
  children?: AdminMenuLeafItemConfig[];
}

export type AdminMenuItemConfig = AdminMenuLeafItemConfig | AdminMenuGroupItemConfig;
