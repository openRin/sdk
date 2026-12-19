import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadOAuthOidcAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW.ts")).oauthOidcAdmin;
    case "en":
      return (await import("./dictionaries/en.ts")).oauthOidcAdmin;
    case "ja":
      return (await import("./dictionaries/ja.ts")).oauthOidcAdmin;
    default:
      return (await import("./dictionaries/zh-CN.ts")).oauthOidcAdmin;
  }
}
