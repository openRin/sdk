<script setup lang="ts">
import {
  type SettingsFormState,
  sessionState,
  useAdminI18n,
  useAvatarUpload,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import {
  DEFAULT_LOCALE_TIMEZONES,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import {
  RinButton,
  RinCheckbox,
  RinColumn,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSelect,
  toast,
} from "@openrin/ui";
import { User } from "lucide-vue-next";
import { computed } from "vue";
import SiteHeadSettingsCard from "./SiteHeadSettingsCard.vue";
import TimezoneCombobox from "./TimezoneCombobox.vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { localeSelectOptions, t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const FAVICON_VARIANT_SPECS = [
  { key: "sm", width: 32, format: "webp", quality: 0.82 },
  { key: "md", width: 64, format: "webp", quality: 0.82 },
  { key: "apple", width: 180, format: "webp", quality: 0.84 },
] as const;

const autoTimeZone = computed(() => DEFAULT_LOCALE_TIMEZONES[props.form.defaultLocale] ?? "UTC");

function applyAdminAvatar(openUrl?: (url?: string) => Promise<void>) {
  const url = sessionState.user?.avatarUrl?.trim();
  if (!url) {
    toast.info(t("adminSettings.noAdminAvatar"));
    return;
  }
  if (openUrl) {
    void openUrl(url);
  }
}

function toggleLocale(loc: SupportedLocale) {
  if (props.form.enabledLocales.includes(loc)) {
    if (loc === props.form.defaultLocale || props.form.enabledLocales.length <= 1) return;
    props.form.enabledLocales = props.form.enabledLocales.filter((item) => item !== loc);
  } else {
    props.form.enabledLocales = [...props.form.enabledLocales, loc];
  }
}
</script>

<template>
  <AdminSectionCard :title="t('adminSettings.generalSection')">
    <RinInput
      id="s-name"
      v-model="props.form.siteName"
      :label="t('adminSettings.siteName')"
      required
    />
    <RinInput
      id="s-desc"
      v-model="props.form.siteDescription"
      :label="t('adminSettings.siteDescription')"
    />
    <RinImageUpload
      v-model="props.form.siteFavicon"
      :upload-fn="uploadAvatar"
      :label="t('adminSettings.siteFavicon')"
      :labels="avatarLabels"
      :aspect-ratio="1"
      :output-width="180"
      :output-radius-ratio="0.22"
      output-format="webp"
      :variant-specs="FAVICON_VARIANT_SPECS"
      shape="rounded"
      @update:variants="props.form.siteFaviconVariants = $event"
    >
      <template #actions="{ busy, openUrl }">
        <RinButton
          type="button"
          variant="secondary"
          size="sm"
          :disabled="busy"
          @click="applyAdminAvatar(openUrl)"
        >
          <User :size="14" />
          <span>{{ t("adminSettings.useAdminAvatar") }}</span>
        </RinButton>
      </template>
    </RinImageUpload>

    <RinColumn :gap="1">
      <RinCheckbox
        id="s-blurhash-enabled"
        v-model="props.form.blurhashEnabled"
        :label="t('adminSettings.blurhashEnabled')"
      />
      <span class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminSettings.blurhashEnabledHint") }}
      </span>
    </RinColumn>
  </AdminSectionCard>

  <AdminSectionCard :title="t('adminSettings.i18nSection')">
    <RinSelect
      id="s-def-loc"
      :model-value="props.form.defaultLocale"
      :label="t('adminSettings.defaultLocale')"
      :options="localeSelectOptions"
      @update:model-value="props.form.defaultLocale = $event as SupportedLocale"
    />

    <RinColumn :gap="2">
      <span class="rin-field-label">{{ t("adminSettings.enabledLocales") }}</span>
      <RinRow :gap="2" wrap>
        <button
          v-for="loc in SUPPORTED_LOCALES"
          :key="loc"
          type="button"
          class="admin-locale-tab"
          :aria-pressed="props.form.enabledLocales.includes(loc) ? 'true' : 'false'"
          :data-active="props.form.enabledLocales.includes(loc) ? 'true' : undefined"
          @click="toggleLocale(loc)"
        >
          {{ LOCALE_LABELS[loc] }}
        </button>
      </RinRow>
    </RinColumn>

    <RinColumn :gap="1">
      <TimezoneCombobox
        id="s-timezone"
        v-model="props.form.timezone"
        :label="t('adminSettings.siteTimezone')"
        :auto-timezone="autoTimeZone"
      />
      <span class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminSettings.timezoneHint") }}
      </span>
    </RinColumn>
  </AdminSectionCard>

  <SiteHeadSettingsCard :form="props.form" />
</template>

<style scoped lang="less">
.admin-locale-tab {
  padding: 0.375rem 0.75rem;
  border-radius: var(--rin-radius-md);
  font-size: 0.75rem;
  font-weight: 500;
  border: 1px dashed var(--rin-border);
  background: var(--rin-surface-subtle);
  color: var(--rin-text-muted);
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  cursor: pointer;

  &:hover {
    border-color: var(--rin-text-muted);
    color: var(--rin-text);
  }

  &:focus-visible {
    outline: 2px solid var(--rin-accent);
    outline-offset: 2px;
  }

  &[data-active="true"] {
    border-style: solid;
    border-color: var(--rin-accent);
    background: var(--rin-surface);
    color: var(--rin-text);
    font-weight: 600;
  }
}
</style>
