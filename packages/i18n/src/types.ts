import type { en } from "./dictionaries/en.ts";
import type { CoreServerErrorKey } from "./errors/en.ts";

export type TranslateParams = Record<string, string | number>;

export type DictionaryShape<T extends Readonly<Record<string, Readonly<Record<string, string>>>>> =
  {
    readonly [Section in keyof T]: {
      readonly [Key in keyof T[Section]]: string;
    };
  };

type Join<K, P> = K extends string ? (P extends string ? `${K}.${P}` : never) : never;

export type FlattenDictionaryKeys<
  T extends Readonly<Record<string, Readonly<Record<string, string>>>>,
> = {
  [Section in keyof T]: Join<Section, keyof T[Section]>;
}[keyof T];

export type AssertExactFlatKeys<
  Base extends Readonly<Record<string, string>>,
  Actual extends Readonly<Record<keyof Base, string>> &
    Readonly<Record<Exclude<keyof Actual, keyof Base>, never>>,
> = [Base, Actual] extends [unknown, unknown] ? true : never;

export type AssertExactDictionary<
  Base extends Readonly<Record<string, Readonly<Record<string, string>>>>,
  Actual extends DictionaryShape<Base> & {
    readonly [Section in Exclude<keyof Actual, keyof Base>]: never;
  } & {
    readonly [Section in keyof Base & keyof Actual]: {
      readonly [Key in Exclude<keyof Actual[Section], keyof Base[Section]>]: never;
    };
  },
> = [Base, Actual] extends [unknown, unknown] ? true : never;

export type CoreTranslationKey = FlattenDictionaryKeys<typeof en>;
export type CoreKeyMap = { readonly [K in CoreTranslationKey]: true };
export type CoreErrorMap = { readonly [K in CoreServerErrorKey]: true };

export type TryTranslateFn = (key: string, params?: TranslateParams) => string | undefined;
export type DynamicTranslateFn = (key: string, params?: TranslateParams) => string;
