import type { TranslationDictionary } from "./zh-CN.ts";
import { zhTW_admin_access } from "./zh-TW/admin-access.ts";
import { zhTW_admin_content } from "./zh-TW/admin-content.ts";
import { zhTW_admin_core } from "./zh-TW/admin-core.ts";
import { zhTW_admin_ops } from "./zh-TW/admin-ops.ts";
import { zhTW_admin_settings } from "./zh-TW/admin-settings.ts";
import { zhTW_public } from "./zh-TW/public.ts";

export const zhTW: TranslationDictionary = {
  ...zhTW_public,
  ...zhTW_admin_core,
  ...zhTW_admin_content,
  ...zhTW_admin_ops,
  ...zhTW_admin_access,
  ...zhTW_admin_settings,
};
