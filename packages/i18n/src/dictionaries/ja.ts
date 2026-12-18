import type { AssertExactDictionary } from "../types.ts";
import type { en } from "./en.ts";
import { ja_admin_access } from "./ja/admin-access.ts";
import { ja_admin_core } from "./ja/admin-core.ts";
import { ja_admin_ops } from "./ja/admin-ops.ts";
import { ja_admin_settings } from "./ja/admin-settings.ts";
import { ja_public } from "./ja/public.ts";

export const ja = {
  ...ja_public,
  ...ja_admin_core,
  ...ja_admin_ops,
  ...ja_admin_access,
  ...ja_admin_settings,
} as const;

type _AssertParity = AssertExactDictionary<typeof en, typeof ja>;
