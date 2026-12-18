import type { SupportedLocale } from "@openrin/contracts/lite";
import { type CoreServerErrorKey, EN_SERVER_ERRORS } from "./errors/en.ts";
import { JA_SERVER_ERRORS } from "./errors/ja.ts";
import { ZH_CN_SERVER_ERRORS } from "./errors/zh-CN.ts";
import { ZH_TW_SERVER_ERRORS } from "./errors/zh-TW.ts";
import type { ServerErrorKey, ServerErrorKeyRegistry } from "./index.ts";
import { interpolate } from "./interpolate.ts";
import {
  isRegisteredServerErrorKey,
  lookupRegisteredServerError,
  registerServerErrors,
} from "./registry.ts";
import { matchLocaleTag, resolveRequestLocale } from "./routing.ts";
import type { TranslateParams } from "./types.ts";

export type { CoreServerErrorKey } from "./errors/en.ts";
export type { ServerErrorKey, ServerErrorKeyRegistry };
export { matchLocaleTag, registerServerErrors, resolveRequestLocale };

export const SERVER_ERROR_MESSAGES: Record<
  SupportedLocale,
  Readonly<Record<CoreServerErrorKey, string>>
> = {
  en: EN_SERVER_ERRORS,
  "zh-CN": ZH_CN_SERVER_ERRORS,
  "zh-TW": ZH_TW_SERVER_ERRORS,
  ja: JA_SERVER_ERRORS,
};

export function isServerErrorKey(value: string): value is ServerErrorKey {
  return Object.hasOwn(EN_SERVER_ERRORS, value) || isRegisteredServerErrorKey(value);
}

export function translateServerError(
  locale: SupportedLocale,
  key: ServerErrorKey,
  params?: TranslateParams,
): string {
  const dict = (SERVER_ERROR_MESSAGES[locale] ?? EN_SERVER_ERRORS) as Record<string, string>;
  const template =
    dict[key] ??
    lookupRegisteredServerError(locale, key) ??
    (EN_SERVER_ERRORS as Record<string, string>)[key] ??
    key;
  return interpolate(template, params);
}
