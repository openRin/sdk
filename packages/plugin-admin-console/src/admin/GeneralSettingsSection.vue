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
  isValidTimeZone,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import {
  RinButton,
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

const COMMON_TIMEZONES = [
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Singapore",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Los_Angeles",
  "Australia/Sydney",
] as const;

const props = defineProps<{
  form: SettingsFormState;
}>();

const { localeSelectOptions, t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

function formatTimeZoneOptionLabel(tz: string): string {
  if (tz === "UTC") return "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    const offset = parts
      .find((p) => p.type === "timeZoneName")
      ?.value.replace(/^GMT/, "UTC")
      .replace(/^UTC[+-]0(?:0:00)?$/, "UTC");
    return offset ? `${tz} (${offset})` : tz;
  } catch {
    return tz;
  }
}

const browserTimeZone = (() => {
  try {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return detected && isValidTimeZone(detected) ? detected : "";
  } catch {
    return "";
  }
})();

const timezoneSelectOptions = computed(() => {
  const autoTz = DEFAULT_LOCALE_TIMEZONES[props.form.defaultLocale] ?? "UTC";
  const zones: string[] = [...COMMON_TIMEZONES];
  const savedTz = props.form.timezone.trim();
  if (savedTz && !zones.includes(savedTz)) {
    zones.unshift(savedTz);
  }
  if (browserTimeZone && !zones.includes(browserTimeZone)) {
    zones.push(browserTimeZone);
  }
  return [
    {
      value: "",
      label: t("adminSettings.timezoneAuto", { timezone: autoTz }),
    },
    ...zones.map((tz) => ({
      value: tz,
      label: formatTimeZoneOptionLabel(tz),
    })),
  ];
});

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
      :output-width="256"
      :output-radius-ratio="0.22"
      output-format="webp"
      shape="rounded"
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
          :data-active="props.form.enabledLocales.includes(loc) ? 'true' : undefined"
          :style="props.form.enabledLocales.includes(loc) ? undefined : 'opacity: 0.6;'"
          @click="toggleLocale(loc)"
        >
          {{ LOCALE_LABELS[loc] }}
        </button>
      </RinRow>
    </RinColumn>

    <RinColumn :gap="1">
      <RinSelect
        id="s-timezone"
        :model-value="props.form.timezone"
        :label="t('adminSettings.siteTimezone')"
        :options="timezoneSelectOptions"
        @update:model-value="props.form.timezone = $event"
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
  border: 1px solid var(--rin-border);
  background: var(--rin-surface-muted);
  color: var(--rin-text-muted);
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--rin-accent);
    outline-offset: 2px;
  }

  &[data-active="true"] {
    border-color: var(--rin-accent);
    background: var(--rin-surface);
    color: var(--rin-text);
  }
}
</style>
