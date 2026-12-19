<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { formatDateTimeInTimeZone, isValidTimeZone } from "@openrin/contracts";
import { useDismissableLayer, useFloatingPosition } from "@openrin/ui";
import { Check, ChevronDown, Clock, X } from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import {
  buildTimeZoneCatalog,
  filterTimeZoneEntries,
  formatUtcOffsetLabel,
  getAllIanaTimeZones,
  getBrowserTimeZone,
  resolveCanonicalTimeZone,
} from "./timezone-utils.ts";

interface DisplayOption {
  readonly value: string;
  readonly label: string;
  readonly offset: string;
}

const props = withDefaults(
  defineProps<{
    modelValue: string;
    autoTimezone: string;
    id?: string;
    label?: string;
    disabled?: boolean;
  }>(),
  { id: undefined, label: undefined, disabled: false },
);
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const { t } = useAdminI18n();
const autoId = useId();
const controlId = computed(() => props.id ?? autoId);
const listboxId = computed(() => `${controlId.value}-listbox`);
const open = ref(false);
const activeIndex = ref(-1);
const isFiltering = ref(false);
const inputText = ref(props.modelValue);
const invalidInput = ref(false);
const nowTick = ref(new Date());
const controlRef = ref<HTMLDivElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const menuRef = ref<HTMLDivElement | null>(null);

let previewTimer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  previewTimer = setInterval(() => {
    nowTick.value = new Date();
  }, 30_000);
});
onBeforeUnmount(() => {
  if (previewTimer) clearInterval(previewTimer);
});

const browserTz = getBrowserTimeZone();
const catalog = computed(() =>
  buildTimeZoneCatalog(getAllIanaTimeZones([props.modelValue, browserTz])),
);
const autoOffset = computed(() => formatUtcOffsetLabel(props.autoTimezone));
const autoLabel = computed(() => t("adminSettings.timezoneAuto", { timezone: props.autoTimezone }));
const searchQuery = computed(() => (isFiltering.value ? inputText.value : ""));
const filteredZones = computed(() => filterTimeZoneEntries(catalog.value, searchQuery.value, 120));
const displayOptions = computed<DisplayOption[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const showAuto =
    !q ||
    autoLabel.value.toLowerCase().includes(q) ||
    props.autoTimezone.toLowerCase().includes(q) ||
    "auto".includes(q);
  const autoOpt: DisplayOption[] = showAuto
    ? [{ value: "", label: autoLabel.value, offset: autoOffset.value }]
    : [];
  return [
    ...autoOpt,
    ...filteredZones.value.map((e) => ({ value: e.value, label: e.value, offset: e.offset })),
  ];
});

const effectiveTimeZone = computed(() => {
  const typed = resolveCanonicalTimeZone(inputText.value, catalog.value);
  if (typed) return typed;
  const saved = props.modelValue.trim();
  return saved && isValidTimeZone(saved) ? saved : props.autoTimezone;
});
const previewText = computed(() =>
  t("adminSettings.timezonePreview", {
    timezone: effectiveTimeZone.value,
    time: formatDateTimeInTimeZone(nowTick.value.toISOString(), effectiveTimeZone.value),
  }),
);
const hasValueOrText = computed(() => Boolean(inputText.value.trim() || props.modelValue.trim()));

watch(
  () => props.modelValue,
  (next) => {
    inputText.value = next;
    invalidInput.value = false;
    isFiltering.value = false;
  },
);

const { coords } = useFloatingPosition({
  open,
  triggerRef: controlRef,
  contentRef: menuRef,
  align: "start",
  sideOffset: 6,
  minWidth: 220,
  matchTriggerWidth: true,
  estimatedHeight: () => Math.min(Math.max(displayOptions.value.length, 1) * 34 + 12, 260),
});
const menuStyle = computed(() => ({
  top: `${coords.value.top}px`,
  left: `${coords.value.left}px`,
  minWidth: `${coords.value.minWidth}px`,
}));

function closeDropdown() {
  open.value = false;
  activeIndex.value = -1;
}

function openMenu() {
  if (props.disabled) return;
  open.value = true;
  activeIndex.value = Math.max(
    displayOptions.value.findIndex((o) => o.value === props.modelValue),
    0,
  );
}

function commitInputValue(closeAfter = false) {
  const resolved = resolveCanonicalTimeZone(inputText.value, catalog.value);
  if (resolved !== null) {
    invalidInput.value = false;
    inputText.value = resolved;
    if (resolved !== props.modelValue) emit("update:modelValue", resolved);
  } else {
    invalidInput.value = true;
  }
  isFiltering.value = false;
  if (closeAfter) closeDropdown();
}

function applySelection(value: string, focusInput = true) {
  invalidInput.value = false;
  inputText.value = value;
  isFiltering.value = false;
  emit("update:modelValue", value);
  if (focusInput) inputRef.value?.focus();
}

function selectOption(opt: DisplayOption) {
  applySelection(opt.value);
  closeDropdown();
}

function clearToAuto() {
  if (props.disabled) return;
  applySelection("");
  activeIndex.value = 0;
}

function onInput(event: Event) {
  inputText.value = (event.target as HTMLInputElement).value;
  isFiltering.value = true;
  invalidInput.value = false;
  open.value = true;
  activeIndex.value = displayOptions.value.length > 0 ? 0 : -1;
}

function onKeydown(event: KeyboardEvent) {
  if (props.disabled) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!open.value) return openMenu();
    const len = displayOptions.value.length;
    if (!len) return;
    activeIndex.value = (activeIndex.value + (event.key === "ArrowDown" ? 1 : -1) + len) % len;
    menuRef.value
      ?.querySelector(`[data-option-index="${activeIndex.value}"]`)
      ?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter" && open.value) {
    event.preventDefault();
    const opt = activeIndex.value >= 0 ? displayOptions.value[activeIndex.value] : undefined;
    const isEmptyFilter =
      isFiltering.value && resolveCanonicalTimeZone(inputText.value, catalog.value) === "";
    if (!isEmptyFilter && opt) selectOption(opt);
    else commitInputValue(true);
  } else if (event.key === "Escape" && open.value) {
    event.preventDefault();
    inputText.value = props.modelValue;
    invalidInput.value = false;
    isFiltering.value = false;
    closeDropdown();
  } else if (event.key === "Tab" && open.value) {
    commitInputValue(true);
  }
}

useDismissableLayer({
  open,
  refs: [controlRef, menuRef],
  onDismiss: () => commitInputValue(true),
  closeOnEscape: false,
});
</script>

<template>
  <div class="rin-field">
    <label v-if="props.label" :for="controlId" class="rin-field-label">{{ props.label }}</label>
    <div ref="controlRef" class="tz-combobox-control" :data-invalid="invalidInput ? 'true' : undefined" :data-disabled="props.disabled ? 'true' : undefined">
      <input :id="controlId" ref="inputRef" type="text" role="combobox" autocomplete="off" spellcheck="false" class="tz-combobox-input" :value="inputText" :placeholder="props.modelValue ? t('adminSettings.timezonePlaceholder') : autoLabel" :disabled="props.disabled" aria-autocomplete="list" :aria-expanded="open ? 'true' : 'false'" :aria-controls="listboxId" :aria-invalid="invalidInput ? 'true' : undefined" :aria-activedescendant="open && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined" @focus="openMenu" @click="openMenu" @input="onInput" @keydown="onKeydown" @blur="() => { if (!open) commitInputValue(false); }" />
      <div class="tz-combobox-actions">
        <button v-if="hasValueOrText && !props.disabled" type="button" class="tz-combobox-icon-btn" :title="t('adminSettings.timezoneClear')" :aria-label="t('adminSettings.timezoneClear')" @mousedown.prevent @click="clearToAuto"><X :size="14" /></button>
        <button type="button" class="tz-combobox-icon-btn" tabindex="-1" :disabled="props.disabled" :aria-label="props.label ?? t('adminSettings.siteTimezone')" @mousedown.prevent @click="open ? commitInputValue(true) : (inputRef?.focus(), openMenu())"><ChevronDown :size="14" class="tz-combobox-chevron" :data-open="open ? 'true' : undefined" /></button>
      </div>
    </div>
    <span v-if="invalidInput" class="tz-combobox-error">{{ t("adminSettings.timezoneInvalid") }}</span>
    <span class="tz-combobox-preview"><Clock :size="12" class="tz-combobox-preview-icon" /><span>{{ previewText }}</span></span>
    <Teleport to="body">
      <div v-if="open" :id="listboxId" ref="menuRef" role="listbox" :style="menuStyle" class="tz-combobox-menu">
        <div v-if="displayOptions.length === 0" class="tz-combobox-empty">{{ t("adminSettings.timezoneNoMatch") }}</div>
        <button v-for="(opt, index) in displayOptions" :id="`${listboxId}-opt-${index}`" :key="opt.value || '__auto__'" type="button" role="option" :data-option-index="index" :aria-selected="opt.value === props.modelValue ? 'true' : 'false'" :data-selected="opt.value === props.modelValue ? 'true' : undefined" :data-active="activeIndex === index ? 'true' : undefined" class="tz-combobox-option" @mousedown.prevent @click="selectOption(opt)" @mouseenter="activeIndex = index">
          <span class="tz-combobox-option-label">{{ opt.label }}</span>
          <span class="tz-combobox-option-meta"><span v-if="opt.offset" class="tz-combobox-offset">{{ opt.offset }}</span><Check v-if="opt.value === props.modelValue" :size="14" class="tz-combobox-check" /></span>
        </button>
      </div>
    </Teleport>
  </div>
</template>

<style src="./timezone-combobox.less" scoped lang="less" />
