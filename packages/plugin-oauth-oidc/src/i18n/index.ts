import type { AssertExactDictionary, FlattenDictionaryKeys } from "@openrin/i18n";
import { oauthOidcAdmin as enAdmin } from "./dictionaries/en.ts";
import { oauthOidcAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { oauthOidcAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { oauthOidcAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";

type _ExactZhCNAdmin = AssertExactDictionary<typeof enAdmin, typeof zhCNAdmin>;
type _ExactZhTWAdmin = AssertExactDictionary<typeof enAdmin, typeof zhTWAdmin>;
type _ExactJaAdmin = AssertExactDictionary<typeof enAdmin, typeof jaAdmin>;
void (null as unknown as _ExactZhCNAdmin | _ExactZhTWAdmin | _ExactJaAdmin);

export type OAuthOidcTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;

type OAuthOidcKeyMap = {
  readonly [K in OAuthOidcTranslationKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends OAuthOidcKeyMap {}
}

export const OAUTH_OIDC_ADMIN_DICTIONARIES = {
  en: enAdmin,
  "zh-CN": zhCNAdmin,
  "zh-TW": zhTWAdmin,
  ja: jaAdmin,
} as const;
