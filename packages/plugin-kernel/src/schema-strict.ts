import type { RequiredLocaleMap } from "@openrin/contracts";
import type { PluginConfigCondition } from "./schema.ts";

export interface StrictPluginConfigFieldI18nEntry {
  readonly label: string;
  readonly description?: string;
  readonly placeholder?: string;
}

export type StrictPluginConfigOption =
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

export interface StrictPluginConfigFieldBase<TType extends string, TValue> {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly type: TType;
  readonly defaultValue?: TValue;
  readonly required?: boolean;
  readonly placeholder?: string;
  readonly section?: "primary" | "advanced";
  readonly when?: PluginConfigCondition;
  readonly i18n: RequiredLocaleMap<StrictPluginConfigFieldI18nEntry>;
}

export type StrictPluginConfigField =
  | (StrictPluginConfigFieldBase<"string", string> & {
      readonly minLength?: number;
      readonly maxLength?: number;
    })
  | (StrictPluginConfigFieldBase<"textarea", string> & {
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly rows?: number;
    })
  | (StrictPluginConfigFieldBase<"secret", string> & {
      readonly minLength?: number;
      readonly maxLength?: number;
    })
  | StrictPluginConfigFieldBase<"url", string>
  | StrictPluginConfigFieldBase<"color", string>
  | (StrictPluginConfigFieldBase<"number", number> & {
      readonly min?: number;
      readonly max?: number;
      readonly step?: number;
    })
  | StrictPluginConfigFieldBase<"boolean", boolean>
  | (StrictPluginConfigFieldBase<"select", string> & {
      readonly options: readonly StrictPluginConfigOption[];
    })
  | (StrictPluginConfigFieldBase<"multiselect", readonly string[]> & {
      readonly options: readonly StrictPluginConfigOption[];
    })
  | (StrictPluginConfigFieldBase<"stringArray", readonly string[]> & {
      readonly maxItems?: number;
    })
  | {
      readonly key: string;
      readonly label: string;
      readonly description?: string;
      readonly i18n: RequiredLocaleMap<{
        readonly label: string;
        readonly description?: string;
      }>;
      readonly type: "group";
      readonly collapsible?: boolean;
      readonly defaultCollapsed?: boolean;
      readonly when?: PluginConfigCondition;
      readonly fields: readonly StrictPluginConfigField[];
    };

export type StrictPluginConfigSchema = readonly StrictPluginConfigField[];

export function definePluginConfigSchema<const T extends StrictPluginConfigSchema>(schema: T): T {
  return schema;
}
