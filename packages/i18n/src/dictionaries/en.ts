import type { DictionaryShape } from "../types.ts";
import { en_admin_access } from "./en/admin-access.ts";
import { en_admin_core } from "./en/admin-core.ts";
import { en_admin_ops } from "./en/admin-ops.ts";
import { en_admin_settings } from "./en/admin-settings.ts";
import { en_admin_tasks } from "./en/admin-tasks.ts";
import { en_public } from "./en/public.ts";

export const en = {
  ...en_public,
  ...en_admin_core,
  common: {
    ...en_public.common,
    ...en_admin_core.common,
  },
  ...en_admin_ops,
  ...en_admin_access,
  ...en_admin_settings,
  ...en_admin_tasks,
} as const;

export type TranslationDictionary = DictionaryShape<typeof en>;
