import type { CoreErrorMap, CoreKeyMap } from "./types.ts";

// Declared directly in the package root so downstream `declare module "@openrin/i18n"`
// augmentations extend the canonical key registries cleanly.
export interface I18nKeyRegistry extends CoreKeyMap {}
export interface ServerErrorKeyRegistry extends CoreErrorMap {}

export type I18nKey = keyof I18nKeyRegistry & string;
export type TranslationKey = I18nKey;
export type ServerErrorKey = keyof ServerErrorKeyRegistry & string;

export { en, type TranslationDictionary } from "./dictionaries/en.ts";
export { ja } from "./dictionaries/ja.ts";
export { zhCN } from "./dictionaries/zh-CN.ts";
export { zhTW } from "./dictionaries/zh-TW.ts";
export {
  type CoreServerErrorKey,
  isServerErrorKey,
  registerServerErrors,
  SERVER_ERROR_MESSAGES,
  translateServerError,
} from "./errors.ts";
export * from "./routing.ts";
export {
  createTranslator,
  DICTIONARIES,
  registerTranslations,
  type TranslateFn,
  type TranslationSections,
  tryTranslate,
} from "./translator.ts";
export type {
  AssertExactDictionary,
  AssertExactFlatKeys,
  CoreTranslationKey,
  DictionaryShape,
  DynamicTranslateFn,
  FlattenDictionaryKeys,
  TranslateParams,
  TryTranslateFn,
} from "./types.ts";
