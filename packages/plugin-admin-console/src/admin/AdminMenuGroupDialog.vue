<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import {
  type AdminMenuGroupItemConfig,
  LOCALE_LABELS,
  type SupportedLocale,
} from "@openrin/contracts";
import { RinButton, RinCheckbox, RinColumn, RinDialog, RinInput, RinRow } from "@openrin/ui";
import { computed, reactive, ref, watch } from "vue";

const props = defineProps<{
  open: boolean;
  group: AdminMenuGroupItemConfig | null;
  enabledLocales: readonly SupportedLocale[];
  defaultLocale: SupportedLocale;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  save: [group: AdminMenuGroupItemConfig];
}>();

const { t } = useAdminI18n();
const label = ref("");
const collapsed = ref(false);
const visible = ref(true);
const localeLabels = reactive<Record<string, string>>({});
const showError = ref(false);

const dialogTitle = computed(() =>
  props.group
    ? t("adminSettings.adminMenuEditGroupTitle")
    : t("adminSettings.adminMenuCreateGroupTitle"),
);

const extraLocales = computed(() =>
  props.enabledLocales.length > 1 ? props.enabledLocales : [],
);

watch(
  () => [props.open, props.group] as const,
  ([isOpen, grp]) => {
    if (!isOpen) return;
    label.value = grp?.label ?? "";
    collapsed.value = Boolean(grp?.collapsed);
    visible.value = grp?.visible ?? true;
    showError.value = false;
    for (const key of Object.keys(localeLabels)) delete localeLabels[key];
    for (const loc of props.enabledLocales) {
      localeLabels[loc] = grp?.labels?.[loc] ?? "";
    }
  },
  { immediate: true },
);

function handleSave() {
  const trimmedLabel = label.value.trim();
  const labelsOut: Partial<Record<SupportedLocale, string>> = {};
  let hasLocalized = false;
  for (const [loc, raw] of Object.entries(localeLabels)) {
    const val = raw.trim();
    if (val) {
      labelsOut[loc as SupportedLocale] = val;
      hasLocalized = true;
    }
  }
  if (!trimmedLabel && !hasLocalized) {
    showError.value = true;
    return;
  }
  emit("save", {
    id: props.group?.id ?? "",
    kind: "group",
    ...(trimmedLabel ? { label: trimmedLabel } : {}),
    ...(hasLocalized ? { labels: labelsOut } : {}),
    visible: visible.value,
    ...(collapsed.value ? { collapsed: true } : {}),
    children: props.group?.children ? [...props.group.children] : [],
  });
  emit("update:open", false);
}
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="dialogTitle"
    @update:open="emit('update:open', $event)"
  >
    <RinColumn :gap="4">
      <RinColumn :gap="1">
        <RinInput
          v-model="label"
          :label="t('adminSettings.adminMenuGroupNameLabel')"
          :placeholder="t('adminSettings.adminMenuGroupNamePlaceholder')"
          @update:model-value="showError = false"
        />
        <p v-if="showError" class="rin-text menu-dlg-error" data-size="xs">
          {{ t("adminSettings.navLabelRequired") }}
        </p>
      </RinColumn>

      <RinColumn v-if="extraLocales.length > 0" :gap="2">
        <span class="rin-text" data-size="xs" data-weight="medium">
          {{ t("adminSettings.navLocaleLabelsTitle") }}
        </span>
        <RinColumn :gap="2" class="menu-dlg-locales">
          <RinInput
            v-for="loc in extraLocales"
            :key="loc"
            :model-value="localeLabels[loc] ?? ''"
            size="sm"
            :label="LOCALE_LABELS[loc] || loc"
            :placeholder="label || t('adminSettings.adminMenuGroupNamePlaceholder')"
            @update:model-value="(val) => { localeLabels[loc] = val; showError = false; }"
          />
        </RinColumn>
      </RinColumn>

      <RinColumn :gap="2">
        <RinCheckbox v-model="collapsed" :label="t('adminSettings.adminMenuGroupCollapsedLabel')" />
        <p class="rin-text menu-dlg-hint" data-size="xs" data-tone="muted">
          {{ t("adminSettings.adminMenuGroupCollapsedHint") }}
        </p>
        <RinCheckbox v-model="visible" :label="t('adminSettings.adminMenuVisibleLabel')" />
      </RinColumn>
      <RinRow justify="end" :gap="2" class="menu-dlg-actions">
        <RinButton type="button" variant="secondary" size="sm" @click="emit('update:open', false)">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton type="button" size="sm" @click="handleSave">
          {{ t("common.save") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less">
.menu-dlg-error { margin: 0; color: var(--rin-danger); }
.menu-dlg-hint { margin: 0; }
.menu-dlg-actions { padding-top: 0.25rem; }
.menu-dlg-locales {
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface-subtle);
}
</style>
