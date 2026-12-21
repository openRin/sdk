import type { AssertExactDictionary } from "../types.ts";
import type { en, TranslationDictionary } from "./en.ts";
import { ja_admin_access } from "./ja/admin-access.ts";
import { ja_admin_core } from "./ja/admin-core.ts";
import { ja_admin_ops } from "./ja/admin-ops.ts";
import { ja_admin_settings } from "./ja/admin-settings.ts";
import { ja_admin_tasks } from "./ja/admin-tasks.ts";
import { ja_public } from "./ja/public.ts";

const _ja = {
  ...ja_public,
  ...ja_admin_core,
  common: {
    ...ja_public.common,
    ...ja_admin_core.common,
  },
  ...ja_admin_ops,
  ...ja_admin_access,
  ...ja_admin_settings,
  ...ja_admin_tasks,
} as const;

type _AssertParity = AssertExactDictionary<typeof en, typeof _ja>;

export const ja: TranslationDictionary = _ja;
