import { ja_admin_access } from "./ja/admin-access.ts";
import { ja_admin_content } from "./ja/admin-content.ts";
import { ja_admin_core } from "./ja/admin-core.ts";
import { ja_admin_ops } from "./ja/admin-ops.ts";
import { ja_admin_settings } from "./ja/admin-settings.ts";
import { ja_public } from "./ja/public.ts";
import type { TranslationDictionary } from "./zh-CN.ts";

export const ja: TranslationDictionary = {
  ...ja_public,
  ...ja_admin_core,
  ...ja_admin_content,
  ...ja_admin_ops,
  ...ja_admin_access,
  ...ja_admin_settings,
};
