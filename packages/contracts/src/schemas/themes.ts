import type { LocalizedMetaMap, RequiredLocaleMap } from "../i18n/localized-meta.ts";

export type ThemeSettingFieldI18nEntry = {
  readonly label?: string;
  readonly description?: string;
};

export type StrictThemeSettingFieldI18nEntry = {
  readonly label: string;
  readonly description?: string;
};

export type ThemeSettingOption = {
  readonly label: string;
  readonly value: string;
  readonly i18n?: Readonly<Partial<Record<string, string>>>;
  readonly unlocalized?: boolean;
};

export type StrictThemeSettingOption =
  | {
      readonly label: string;
      readonly value: string;
      readonly i18n: RequiredLocaleMap<string>;
      readonly unlocalized?: false;
    }
  | {
      readonly label: string;
      readonly value: string;
      readonly unlocalized: true;
      readonly i18n?: Readonly<Partial<Record<string, string>>>;
    };

export type ThemeSettingFieldBase<TType extends string, TValue> = {
  key: string;
  label: string;
  description?: string;
  i18n?: Readonly<Partial<Record<string, ThemeSettingFieldI18nEntry>>>;
  type: TType;
  defaultValue: TValue;
};

export type StrictThemeSettingFieldBase<TType extends string, TValue> = {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly i18n: RequiredLocaleMap<StrictThemeSettingFieldI18nEntry>;
  readonly type: TType;
  readonly defaultValue: TValue;
};

export type ThemeSettingField =
  | ThemeSettingFieldBase<"text", string>
  | ThemeSettingFieldBase<"textarea", string>
  | ThemeSettingFieldBase<"color", string>
  | ThemeSettingFieldBase<"boolean", boolean>
  | (ThemeSettingFieldBase<"number", number> & { min?: number; max?: number; step?: number })
  | (ThemeSettingFieldBase<"select", string> & {
      options: readonly ThemeSettingOption[];
    });

export type StrictThemeSettingField =
  | StrictThemeSettingFieldBase<"text", string>
  | StrictThemeSettingFieldBase<"textarea", string>
  | StrictThemeSettingFieldBase<"color", string>
  | StrictThemeSettingFieldBase<"boolean", boolean>
  | (StrictThemeSettingFieldBase<"number", number> & {
      readonly min?: number;
      readonly max?: number;
      readonly step?: number;
    })
  | (StrictThemeSettingFieldBase<"select", string> & {
      readonly options: readonly StrictThemeSettingOption[];
    });

export type ThemeSettingsSchema = readonly ThemeSettingField[];
export type StrictThemeSettingsSchema = readonly StrictThemeSettingField[];

export function defineThemeSettingsSchema<const T extends StrictThemeSettingsSchema>(schema: T): T {
  return schema;
}

export type ThemeSettingValues = Record<string, string | number | boolean>;

export interface ThemeMetadata {
  id: string;
  name: string;
  version: string;
  description: string;
  i18n?: LocalizedMetaMap;
  author?: string;
  builtInThemeToggle?: boolean;
  settingsSchema: ThemeSettingsSchema;
}
