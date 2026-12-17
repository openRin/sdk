import { zhCN_admin_access } from "./zh-CN/admin-access.ts";
import { zhCN_admin_content } from "./zh-CN/admin-content.ts";
import { zhCN_admin_core } from "./zh-CN/admin-core.ts";
import { zhCN_admin_ops } from "./zh-CN/admin-ops.ts";
import { zhCN_admin_settings } from "./zh-CN/admin-settings.ts";
import { zhCN_public } from "./zh-CN/public.ts";

export const zhCN = {
  ...zhCN_public,
  ...zhCN_admin_core,
  ...zhCN_admin_content,
  ...zhCN_admin_ops,
  ...zhCN_admin_access,
  ...zhCN_admin_settings,
} as const;

export type TranslationDictionary = {
  [Section in keyof typeof zhCN]: {
    [Key in keyof (typeof zhCN)[Section]]: string;
  };
};
