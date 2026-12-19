import * as v from "../validate.ts";
import { isValidTimeZone, SUPPORTED_LOCALES } from "./locale-constants.ts";

export {
  DEFAULT_LOCALE_TIMEZONES,
  formatDateInTimeZone,
  formatDateTimeInTimeZone,
  type I18nSettings,
  isValidTimeZone,
  LOCALE_LABELS,
  LOCALE_URL_SEGMENTS,
  resolveEffectiveTimeZone,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "./locale-constants.ts";

export const SupportedLocaleSchema = v.picklist(SUPPORTED_LOCALES);

export const I18nSettingsSchema = v.object({
  defaultLocale: SupportedLocaleSchema,
  enabledLocales: v.pipe(v.array(SupportedLocaleSchema), v.minLength(1)),
  showUntranslatedInList: v.boolean(),
  timezone: v.optional(
    v.pipe(
      v.string(),
      v.trim(),
      v.maxLength(64),
      v.check((val) => val === "" || isValidTimeZone(val), "Invalid IANA timezone"),
    ),
  ),
});
