import type { TranslationDictionary } from "./zh-CN.ts";
import { zh_TW_admin_access } from "./zh-TW/admin-access.ts";
import { zh_TW_admin_core } from "./zh-TW/admin-core.ts";
import { zh_TW_admin_ops } from "./zh-TW/admin-ops.ts";
import { zh_TW_admin_settings } from "./zh-TW/admin-settings.ts";
import { zh_TW_public } from "./zh-TW/public.ts";

export const zhTW: TranslationDictionary = {
  ...zh_TW_public,
  ...zh_TW_admin_core,
  ...zh_TW_admin_ops,
  ...zh_TW_admin_access,
  ...zh_TW_admin_settings,
};
