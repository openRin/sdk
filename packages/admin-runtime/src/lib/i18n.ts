import { LOCALE_LABELS, SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import type {
  DynamicTranslateFn,
  I18nKeyRegistry,
  TranslateParams,
  TranslationKey,
  TryTranslateFn,
} from "@openrin/i18n";
import { loadTryTranslator } from "@openrin/i18n/async";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import type { RinLocaleMenuItem, RinSelectOption } from "@openrin/ui";
import { computed, ref } from "vue";
import { ensureAdminPluginLocalesLoaded, lookupAdminPluginMessage } from "./admin-kernel.ts";
import {
  type AdminExtKey,
  ensureAdminExtLocaleLoaded,
  isAdminExtLocaleLoaded,
  lookupAdminExtMessage,
} from "./i18n-ext.ts";

type AdminExtKeyMap = { readonly [K in AdminExtKey]: true };

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends AdminExtKeyMap {}
}

declare module "@openrin/plugin-kernel/admin" {
  interface AdminI18nKeyRegistry extends I18nKeyRegistry {}
}

export type AdminTranslationKey = TranslationKey;
export type AdminTranslateFn = (key: AdminTranslationKey, params?: TranslateParams) => string;

const STORAGE_KEY = "rin-admin-locale";

function detectInitialLocale(): SupportedLocale {
  try {
    const saved = normalizeLocaleTag(window.localStorage.getItem(STORAGE_KEY));
    if (saved) return saved;
  } catch {
    // Ignore storage access errors
  }

  const navLang = typeof window !== "undefined" ? (window.navigator?.language ?? "") : "";
  const exact = normalizeLocaleTag(navLang);
  if (exact) return exact;
  const lower = navLang.toLowerCase();
  if (lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.includes("hant")) {
    return "zh-TW";
  }
  if (lower.startsWith("zh")) return "zh-CN";
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("en")) return "en";
  return "zh-CN";
}

const activeLocale = ref<SupportedLocale>(detectInitialLocale());
const loadedTranslators = new Map<SupportedLocale, TryTranslateFn>();
const pendingLoads = new Map<SupportedLocale, Promise<void>>();
const loadedLocaleRevision = ref(0);
let localeSwitchSeq = 0;

export function getAdminLocale(): SupportedLocale {
  return activeLocale.value;
}

if (typeof document !== "undefined") {
  document.documentElement.lang = activeLocale.value;
}

export async function ensureAdminLocaleLoaded(
  locale: SupportedLocale = activeLocale.value,
): Promise<void> {
  const loadBase = async (): Promise<void> => {
    if (loadedTranslators.has(locale)) return;
    let pending = pendingLoads.get(locale);
    if (!pending) {
      pending = loadTryTranslator(locale)
        .then((translator) => {
          loadedTranslators.set(locale, translator);
          loadedLocaleRevision.value += 1;
        })
        .finally(() => {
          pendingLoads.delete(locale);
        });
      pendingLoads.set(locale, pending);
    }
    await pending;
  };

  const loadExt = async (): Promise<void> => {
    if (await ensureAdminExtLocaleLoaded(locale)) {
      loadedLocaleRevision.value += 1;
    }
  };

  await Promise.all([loadBase(), loadExt(), ensureAdminPluginLocalesLoaded(locale)]);
}

export async function setAdminLocale(next: SupportedLocale | string): Promise<void> {
  const normalized = normalizeLocaleTag(next);
  if (!normalized) return;
  const seq = ++localeSwitchSeq;
  await ensureAdminLocaleLoaded(normalized);
  if (seq !== localeSwitchSeq) return;
  activeLocale.value = normalized;
  if (typeof document !== "undefined") {
    document.documentElement.lang = normalized;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, normalized);
  } catch {
    // Ignore storage write errors
  }
}

const sharedLocaleMenuItems = computed<RinLocaleMenuItem[]>(() =>
  SUPPORTED_LOCALES.map((loc) => ({
    locale: loc,
    label: LOCALE_LABELS[loc],
    active: loc === activeLocale.value,
  })),
);
const sharedLocaleSelectOptions: RinSelectOption[] = SUPPORTED_LOCALES.map((loc) => ({
  value: loc,
  label: LOCALE_LABELS[loc],
}));

function formatParams(template: string, params?: TranslateParams): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}|\{(\w+)\}/g, (match, doubleKey, singleKey) => {
    const k = (doubleKey ?? singleKey) as string;
    return k in params ? String(params[k]) : match;
  });
}

export function useAdminI18n() {
  const tryT: TryTranslateFn = (key, params) => {
    const locale = activeLocale.value;
    const pluginMessage = lookupAdminPluginMessage(locale, key);
    if (pluginMessage !== undefined) {
      return formatParams(pluginMessage, params);
    }
    const extMessage = lookupAdminExtMessage(locale, key);
    if (extMessage !== undefined) {
      return formatParams(extMessage, params);
    }
    const translator = loadedTranslators.get(locale);
    if (translator) {
      if (!isAdminExtLocaleLoaded(locale)) {
        void loadedLocaleRevision.value;
        void ensureAdminLocaleLoaded(locale);
      }
      return translator(key, params);
    }
    // Subscribe reactive callers and kick off on-demand loading if called before mount.
    void loadedLocaleRevision.value;
    void ensureAdminLocaleLoaded(locale);
    return undefined;
  };

  const tDynamic: DynamicTranslateFn = (key, params) =>
    tryT(key, params) ?? formatParams(key, params);

  const t: AdminTranslateFn = (key, params) => tDynamic(key, params);

  return {
    locale: activeLocale,
    setLocale: setAdminLocale,
    t,
    tryT,
    tDynamic,
    localeMenuItems: sharedLocaleMenuItems,
    localeSelectOptions: sharedLocaleSelectOptions,
  };
}
