import { coreApi as apiClient, toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import {
  type AdminSettingsResponse,
  resolveLocalizedMetadata,
  type ThemeMetadata,
  type ThemeSettingField,
  type ThemeSettingValues,
} from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import { type RinSelectOption, toast } from "@openrin/ui";
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import {
  buildThemeDefaults,
  type ExtendedThemeSettingField,
  pickLocalizedText,
  safeHexColor,
  serializeThemeSettings,
} from "./theme-settings-helpers.ts";

export { buildThemeDefaults, safeHexColor, serializeThemeSettings };

export function useThemesPage() {
  const { t, locale } = useAdminI18n();
  const router = useRouter();

  const themes = ref<ThemeMetadata[]>([]);
  const appliedThemeId = ref("");
  const selectedThemeId = ref("");
  const draftSettingsByTheme = ref<Record<string, ThemeSettingValues>>({});
  const savedSnapshotsByTheme = ref<Record<string, string>>({});
  const searchQuery = ref("");
  const saving = ref(false);

  function translateOrFallback(key: string, fallback: string): string {
    const translated = t(key as TranslationKey);
    return translated !== key ? translated : fallback;
  }

  function getThemeName(theme: ThemeMetadata): string {
    const resolved = resolveLocalizedMetadata(theme, locale.value);
    if (resolved.name !== theme.name) return resolved.name;
    return translateOrFallback(`adminThemes.name_${theme.id}`, theme.name);
  }

  function getThemeDescription(theme: ThemeMetadata): string {
    return resolveLocalizedMetadata(theme, locale.value).description;
  }

  function getFieldLabel(field: ThemeSettingField): string {
    const ext = field as ExtendedThemeSettingField;
    const inline = pickLocalizedText(ext.i18n, locale.value, (entry) => entry.label);
    if (inline) return inline;
    return translateOrFallback(`adminThemes.field_${field.key}`, field.label);
  }

  function getFieldDescription(field: ThemeSettingField): string | undefined {
    const ext = field as ExtendedThemeSettingField;
    const inline = pickLocalizedText(ext.i18n, locale.value, (entry) => entry.description);
    if (inline) return inline;
    const key = `adminThemes.fieldDesc_${field.key}`;
    const translated = t(key as TranslationKey);
    if (translated !== key) return translated;
    return field.description;
  }

  function getFieldOptions(
    field: Extract<ThemeSettingField, { type: "select" }>,
  ): RinSelectOption[] {
    const opts = (field as ExtendedThemeSettingField).options ?? field.options;
    return opts.map((opt) => {
      const inline = pickLocalizedText(opt.i18n, locale.value, (entry) =>
        typeof entry === "string" ? entry : entry.label,
      );
      return {
        value: opt.value,
        label: inline ?? translateOrFallback(`adminThemes.opt_${opt.value}`, opt.label),
      };
    });
  }

  function hydrateFromSettings(res: AdminSettingsResponse, initial: boolean) {
    const sameThemeSet =
      themes.value.length === res.themes.length &&
      themes.value.every((item) => res.themes.some((next) => next.id === item.id));

    const resolvedActiveId = res.themes.some((item) => item.id === res.activeThemeId)
      ? res.activeThemeId
      : (res.themes[0]?.id ?? res.activeThemeId);

    if (initial || !sameThemeSet) {
      themes.value = [...res.themes].sort((a, b) => {
        if (a.id === resolvedActiveId) return -1;
        if (b.id === resolvedActiveId) return 1;
        return 0;
      });
    } else {
      const byId = new Map(res.themes.map((item) => [item.id, item]));
      themes.value = themes.value.map((item) => byId.get(item.id) ?? item);
    }

    appliedThemeId.value = resolvedActiveId;
    if (initial || !res.themes.some((item) => item.id === selectedThemeId.value)) {
      selectedThemeId.value = resolvedActiveId;
    }

    const nextDrafts = { ...draftSettingsByTheme.value };
    const nextSnapshots = { ...savedSnapshotsByTheme.value };
    for (const theme of res.themes) {
      const baseline =
        theme.id === resolvedActiveId
          ? buildThemeDefaults(theme, res.themeSettings)
          : buildThemeDefaults(theme);
      const baselineSnapshot = serializeThemeSettings(baseline);
      const prevDraft = nextDrafts[theme.id];
      const prevSnapshot = nextSnapshots[theme.id];
      if (
        !prevDraft ||
        (prevSnapshot !== undefined && serializeThemeSettings(prevDraft) === prevSnapshot)
      ) {
        nextDrafts[theme.id] = baseline;
      }
      nextSnapshots[theme.id] = baselineSnapshot;
    }
    draftSettingsByTheme.value = nextDrafts;
    savedSnapshotsByTheme.value = nextSnapshots;
  }

  const cachedSettings = apiClient.peekAdminSettings();
  const loading = ref(!cachedSettings);
  if (cachedSettings) hydrateFromSettings(cachedSettings, true);

  onMounted(async () => {
    try {
      const settingsRes = await apiClient.getAdminSettings();
      hydrateFromSettings(settingsRes, themes.value.length === 0);
    } finally {
      loading.value = false;
    }
  });

  const selectedTheme = computed(
    () => themes.value.find((item) => item.id === selectedThemeId.value) ?? themes.value[0],
  );
  const isSelectedApplied = computed(() => selectedTheme.value?.id === appliedThemeId.value);
  const showSearch = computed(() => themes.value.length >= 6);

  const filteredThemes = computed(() => {
    const q = searchQuery.value.trim().toLowerCase();
    if (!q) return themes.value;
    return themes.value.filter((theme) =>
      [getThemeName(theme), theme.id, theme.author ?? "", getThemeDescription(theme)]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  });

  const currentValues = computed<ThemeSettingValues>(() => {
    const theme = selectedTheme.value;
    if (!theme) return {};
    return draftSettingsByTheme.value[theme.id] ?? buildThemeDefaults(theme);
  });

  const savedSettingsSnapshot = computed(() => {
    const theme = selectedTheme.value;
    if (!theme) return "{}";
    return (
      savedSnapshotsByTheme.value[theme.id] ?? serializeThemeSettings(buildThemeDefaults(theme))
    );
  });

  const hasChanges = computed(
    () => serializeThemeSettings(currentValues.value) !== savedSettingsSnapshot.value,
  );

  function selectTheme(theme: ThemeMetadata) {
    selectedThemeId.value = theme.id;
    if (!draftSettingsByTheme.value[theme.id]) {
      const defaults = buildThemeDefaults(theme);
      draftSettingsByTheme.value = {
        ...draftSettingsByTheme.value,
        [theme.id]: defaults,
      };
      if (savedSnapshotsByTheme.value[theme.id] === undefined) {
        savedSnapshotsByTheme.value = {
          ...savedSnapshotsByTheme.value,
          [theme.id]: serializeThemeSettings(defaults),
        };
      }
    }
  }

  function setFieldValue(key: string, value: string | number | boolean) {
    const theme = selectedTheme.value;
    if (!theme) return;
    draftSettingsByTheme.value = {
      ...draftSettingsByTheme.value,
      [theme.id]: { ...currentValues.value, [key]: value },
    };
  }

  async function handleSave() {
    const theme = selectedTheme.value;
    if (!theme) return;
    const savedValues = { ...currentValues.value };
    saving.value = true;
    try {
      await apiClient.updateTheme({
        activeThemeId: theme.id,
        themeSettings: savedValues,
      });
      appliedThemeId.value = theme.id;
      savedSnapshotsByTheme.value = {
        ...savedSnapshotsByTheme.value,
        [theme.id]: serializeThemeSettings(savedValues),
      };
      toast.success(t("adminThemes.saved", { name: getThemeName(theme) }));
    } catch (err) {
      toastApiError(err, t("adminThemes.saveFailed"));
    } finally {
      saving.value = false;
    }
  }

  return {
    t,
    router,
    themes,
    appliedThemeId,
    searchQuery,
    saving,
    loading,
    selectedTheme,
    isSelectedApplied,
    hasChanges,
    showSearch,
    filteredThemes,
    currentValues,
    getThemeName,
    getThemeDescription,
    getFieldLabel,
    getFieldDescription,
    getFieldOptions,
    selectTheme,
    setFieldValue,
    handleSave,
  };
}
