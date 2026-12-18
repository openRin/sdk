import { zh_CN_admin_access } from "./zh-CN/admin-access.ts";
import { zh_CN_admin_core } from "./zh-CN/admin-core.ts";
import { zh_CN_admin_ops } from "./zh-CN/admin-ops.ts";
import { zh_CN_admin_settings } from "./zh-CN/admin-settings.ts";
import { zh_CN_public } from "./zh-CN/public.ts";

export const zhCN = {
  ...zh_CN_public,
  ...zh_CN_admin_core,
  ...zh_CN_admin_ops,
  ...zh_CN_admin_access,
  ...zh_CN_admin_settings,
} as const;

export type TranslationDictionary = {
  [Section in keyof typeof zhCN]: {
    [Key in keyof (typeof zhCN)[Section]]: string;
  };
};
