import type { AssertExactDictionary } from "../types.ts";
import type { en, TranslationDictionary } from "./en.ts";
import { zh_CN_admin_access } from "./zh-CN/admin-access.ts";
import { zh_CN_admin_core } from "./zh-CN/admin-core.ts";
import { zh_CN_admin_ops } from "./zh-CN/admin-ops.ts";
import { zh_CN_admin_settings } from "./zh-CN/admin-settings.ts";
import { zh_CN_admin_tasks } from "./zh-CN/admin-tasks.ts";
import { zh_CN_public } from "./zh-CN/public.ts";

const _zhCN = {
  ...zh_CN_public,
  ...zh_CN_admin_core,
  common: {
    ...zh_CN_public.common,
    ...zh_CN_admin_core.common,
  },
  ...zh_CN_admin_ops,
  ...zh_CN_admin_access,
  ...zh_CN_admin_settings,
  ...zh_CN_admin_tasks,
} as const;

type _AssertParity = AssertExactDictionary<typeof en, typeof _zhCN>;

export const zhCN: TranslationDictionary = _zhCN;

export type { TranslationDictionary } from "./en.ts";
