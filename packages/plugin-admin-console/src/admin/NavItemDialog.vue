<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import {
  type BuiltinNavItemDTO,
  isSafeNavHref,
  LOCALE_LABELS,
  type SiteNavItemConfig,
  type SupportedLocale,
} from "@openrin/contracts";
import {
  RinButton,
  RinCheckbox,
  RinCode,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
} from "@openrin/ui";
import { computed, reactive, ref, watch } from "vue";
import { cleanLocaleLabels } from "./nav-helpers.ts";

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  item: SiteNavItemConfig | null;
  builtin: BuiltinNavItemDTO | null;
  enabledLocales: SupportedLocale[];
  defaultLocale: SupportedLocale;
}>();

const emit = defineEmits<{ save: [item: SiteNavItemConfig] }>();
const { t } = useAdminI18n();

const href = ref("");
const label = ref("");
const localeLabels = reactive<Record<string, string>>({});
const external = ref(false);
const visible = ref(true);
const externalTouched = ref(false);
const hrefTouched = ref(false);
const submitted = ref(false);

const isBuiltin = computed(() => props.item?.kind === "builtin");
const isEditing = computed(() => props.item !== null);
const dialogTitle = computed(() =>
  isEditing.value ? t("adminSettings.navDialogEditTitle") : t("adminSettings.navDialogAddTitle"),
);
const builtinPath = computed(() => props.builtin?.path ?? props.item?.target ?? "/");
const defaultBuiltinLabel = computed(
  () => props.builtin?.labels[props.defaultLocale] || props.builtin?.defaultLabel || "",
);

const hrefError = computed(() => {
  if (isBuiltin.value) return undefined;
  const trimmed = href.value.trim();
  if (!trimmed) return submitted.value ? t("adminSettings.navHrefInvalid") : undefined;
  return (hrefTouched.value || submitted.value) && !isSafeNavHref(trimmed)
    ? t("adminSettings.navHrefInvalid")
    : undefined;
});

const hasVisibleCustomLabel = computed(
  () =>
    label.value.trim().length > 0 ||
    props.enabledLocales.some((loc) => (localeLabels[loc] ?? "").trim().length > 0),
);

const labelError = computed(() => {
  if (isBuiltin.value || !submitted.value) return undefined;
  return hasVisibleCustomLabel.value ? undefined : t("adminSettings.navLabelRequired");
});

watch(open, (isOpen) => {
  if (!isOpen) return;
  for (const key of Object.keys(localeLabels)) delete localeLabels[key];
  href.value = props.item?.href ?? "";
  label.value = props.item?.label ?? "";
  external.value = Boolean(props.item?.external);
  visible.value = props.item ? props.item.visible : true;
  externalTouched.value = props.item !== null;
  if (props.item?.labels) {
    for (const [loc, val] of Object.entries(props.item.labels)) {
      if (val) localeLabels[loc] = val;
    }
  }
  hrefTouched.value = false;
  submitted.value = false;
});

watch(href, (val) => {
  if (isBuiltin.value) return;
  const trimmed = val.trim();
  if (trimmed.length > 0) hrefTouched.value = true;
  if (!externalTouched.value) external.value = /^https?:\/\//i.test(trimmed);
});

function handleExternalToggle(next: boolean) {
  external.value = next;
  externalTouched.value = true;
}

function handleSubmit() {
  submitted.value = true;
  const trimmedLabel = label.value.trim();
  const labels = cleanLocaleLabels(localeLabels);

  if (isBuiltin.value && props.item) {
    emit("save", {
      id: props.item.id,
      kind: "builtin",
      target: props.item.target ?? props.builtin?.target,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      ...(labels ? { labels } : {}),
      visible: visible.value,
    });
    open.value = false;
    return;
  }

  const trimmedHref = href.value.trim();
  if (!isSafeNavHref(trimmedHref) || !hasVisibleCustomLabel.value) return;

  emit("save", {
    id: props.item?.id ?? "",
    kind: "custom",
    href: trimmedHref,
    ...(trimmedLabel ? { label: trimmedLabel } : {}),
    ...(labels ? { labels } : {}),
    visible: visible.value,
    ...(external.value ? { external: true } : {}),
  });
  open.value = false;
}
</script>

<template>
  <RinDialog v-model:open="open" :title="dialogTitle" size="md">
    <form @submit.prevent="handleSubmit">
      <RinColumn :gap="4">
        <RinColumn v-if="isBuiltin" :gap="1">
          <span class="rin-field-label">{{ t("adminSettings.navHrefLabel") }}</span>
          <RinCode variant="row" :code="builtinPath" />
        </RinColumn>

        <RinColumn v-else :gap="1">
          <RinInput
            id="nav-item-href"
            v-model="href"
            :label="t('adminSettings.navHrefLabel')"
            :placeholder="t('adminSettings.navHrefPlaceholder')"
            :error="hrefError"
          />
          <p v-if="!hrefError" class="rin-text nav-field-hint" data-size="xs" data-tone="muted">
            {{ t("adminSettings.navHrefHint") }}
          </p>
        </RinColumn>

        <RinColumn :gap="1">
          <RinInput
            id="nav-item-label"
            v-model="label"
            :label="t('adminSettings.navLabelLabel')"
            :placeholder="isBuiltin ? defaultBuiltinLabel : t('adminSettings.navLabelPlaceholder')"
            :error="labelError"
          />
          <p v-if="isBuiltin" class="rin-text nav-field-hint" data-size="xs" data-tone="muted">
            {{ t("adminSettings.navBuiltinLabelHint") }}
          </p>
        </RinColumn>

        <RinColumn v-if="props.enabledLocales.length > 1" :gap="2" class="nav-locale-box">
          <span class="rin-field-label">{{ t("adminSettings.navLocaleLabelsTitle") }}</span>
          <RinGrid :cols="2" :gap="3">
            <RinInput
              v-for="loc in props.enabledLocales"
              :id="`nav-item-loc-${loc}`"
              :key="loc"
              :model-value="localeLabels[loc] ?? ''"
              :label="LOCALE_LABELS[loc]"
              :placeholder="
                isBuiltin
                  ? props.builtin?.labels[loc] || props.builtin?.defaultLabel || ''
                  : label.trim() || t('adminSettings.navLabelPlaceholder')
              "
              size="sm"
              @update:model-value="localeLabels[loc] = $event"
            />
          </RinGrid>
        </RinColumn>

        <RinColumn :gap="2">
          <RinCheckbox
            v-if="!isBuiltin"
            id="nav-item-external"
            :model-value="external"
            :label="t('adminSettings.navExternalLabel')"
            @update:model-value="handleExternalToggle"
          />
          <RinCheckbox
            id="nav-item-visible"
            v-model="visible"
            :label="t('adminSettings.navVisibleLabel')"
          />
        </RinColumn>

        <RinRow :gap="2" justify="end">
          <RinButton type="button" variant="secondary" size="sm" @click="open = false">
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton type="submit" size="sm">
            {{ isEditing ? t("common.save") : t("common.add") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>

<style scoped lang="less">
.nav-field-hint { margin: 0; }
.nav-locale-box {
  padding: 0.75rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: color-mix(in srgb, var(--rin-surface-muted) 45%, transparent);
}
</style>
