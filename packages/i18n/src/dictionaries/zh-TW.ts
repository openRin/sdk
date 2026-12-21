import type { AssertExactDictionary } from "../types.ts";
import type { en, TranslationDictionary } from "./en.ts";
import { zh_TW_admin_access } from "./zh-TW/admin-access.ts";
import { zh_TW_admin_core } from "./zh-TW/admin-core.ts";
import { zh_TW_admin_ops } from "./zh-TW/admin-ops.ts";
import { zh_TW_admin_settings } from "./zh-TW/admin-settings.ts";
import { zh_TW_admin_tasks } from "./zh-TW/admin-tasks.ts";
import { zh_TW_public } from "./zh-TW/public.ts";

const _zhTW = {
  ...zh_TW_public,
  ...zh_TW_admin_core,
  common: {
    ...zh_TW_public.common,
    ...zh_TW_admin_core.common,
  },
  ...zh_TW_admin_ops,
  ...zh_TW_admin_access,
  ...zh_TW_admin_settings,
  ...zh_TW_admin_tasks,
} as const;

type _AssertParity = AssertExactDictionary<typeof en, typeof _zhTW>;

export const zhTW: TranslationDictionary = _zhTW;
