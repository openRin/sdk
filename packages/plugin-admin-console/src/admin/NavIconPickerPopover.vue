<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import {
  RinButton,
  RinColumn,
  RinInput,
  RinPopover,
  RinRow,
  RinSegmented,
  type RinSegmentedOption,
  RinSpinner,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { isValidNavIconInput } from "./nav-helpers.ts";
import {
  DEFAULT_SUGGESTED_ICONS,
  fetchIconifyIconPair,
  fetchIconifySvg,
  getIconifyPreviewUrl,
  searchIconifyIcons,
} from "./nav-icon-iconify.ts";

const open = defineModel<boolean>("open", { default: false });

const props = withDefaults(
  defineProps<{
    targetSlot: "default" | "active";
    value: string;
    error?: string;
    align?: "start" | "center" | "end";
  }>(),
  { error: undefined, align: "end" },
);

const emit = defineEmits<{
  selectPair: [payload: { icon: string; activeIcon?: string; iconName: string }];
  selectSingle: [payload: { value: string; iconName?: string }];
}>();

const { t } = useAdminI18n();

const activeTab = ref<"library" | "custom">("library");
const searchQuery = ref("");
const icons = ref<string[]>([...DEFAULT_SUGGESTED_ICONS]);
const searching = ref(false);
const searchError = ref(false);
const loadingIcon = ref<string | null>(null);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let searchController: AbortController | null = null;
let pickController: AbortController | null = null;

const tabOptions = computed<RinSegmentedOption[]>(() => [
  { value: "library", label: t("adminSettings.navIconTabLibrary") },
  { value: "custom", label: t("adminSettings.navIconTabCustom") },
]);

const customError = computed(() => {
  if (props.error) return props.error;
  return props.value.trim() && !isValidNavIconInput(props.value)
    ? t("adminSettings.navIconInvalid")
    : undefined;
});

function abortPending() {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  searchController?.abort();
  searchController = null;
  pickController?.abort();
  pickController = null;
  searching.value = false;
  loadingIcon.value = null;
}

async function runSearch(query: string) {
  searchController?.abort();
  const trimmed = query.trim();
  if (!trimmed) {
    icons.value = [...DEFAULT_SUGGESTED_ICONS];
    searching.value = false;
    searchError.value = false;
    return;
  }

  const controller = new AbortController();
  searchController = controller;
  searching.value = true;
  searchError.value = false;

  try {
    const found = await searchIconifyIcons(trimmed, controller.signal);
    if (controller.signal.aborted) return;
    icons.value = found;
  } catch {
    if (controller.signal.aborted) return;
    icons.value = [];
    searchError.value = true;
  } finally {
    if (!controller.signal.aborted) {
      searching.value = false;
    }
  }
}

watch(open, (isOpen) => {
  if (!isOpen) {
    abortPending();
    return;
  }
  activeTab.value = props.error ? "custom" : "library";
  searchQuery.value = "";
  searchError.value = false;
  loadingIcon.value = null;
  icons.value = [...DEFAULT_SUGGESTED_ICONS];
});

watch(searchQuery, (val) => {
  if (!open.value) return;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  const trimmed = val.trim();
  if (!trimmed) {
    searchController?.abort();
    icons.value = [...DEFAULT_SUGGESTED_ICONS];
    searching.value = false;
    searchError.value = false;
    return;
  }
  debounceTimer = setTimeout(() => {
    void runSearch(trimmed);
  }, 280);
});

onBeforeUnmount(abortPending);

async function handlePickIcon(name: string) {
  if (loadingIcon.value) return;
  pickController?.abort();
  const controller = new AbortController();
  pickController = controller;
  loadingIcon.value = name;

  try {
    if (props.targetSlot === "default") {
      const pair = await fetchIconifyIconPair(name, controller.signal);
      if (controller.signal.aborted) return;
      if (!pair) {
        toast.error(t("adminSettings.navIconFetchFailed"));
        return;
      }
      emit("selectPair", { icon: pair.icon, activeIcon: pair.activeIcon, iconName: name });
      open.value = false;
    } else {
      const svg = await fetchIconifySvg(name, controller.signal);
      if (controller.signal.aborted) return;
      if (!svg) {
        toast.error(t("adminSettings.navIconFetchFailed"));
        return;
      }
      emit("selectSingle", { value: svg, iconName: name });
      open.value = false;
    }
  } finally {
    if (!controller.signal.aborted) {
      loadingIcon.value = null;
    }
  }
}

function handleCustomInput(next: string) {
  emit("selectSingle", { value: next });
}
</script>

<template>
  <RinPopover v-model:open="open" :align="props.align" :side-offset="6">
    <template #trigger>
      <slot name="trigger" />
    </template>

    <RinColumn :gap="3" class="nav-icon-picker-panel" @keydown.escape.stop="open = false">
      <RinSegmented
        :model-value="activeTab"
        :options="tabOptions"
        size="sm"
        :aria-label="t('adminSettings.navIconLabel')"
        @update:model-value="activeTab = $event as 'library' | 'custom'"
      />

      <RinColumn v-if="activeTab === 'library'" :gap="2">
        <RinInput
          v-model="searchQuery"
          size="sm"
          :placeholder="t('adminSettings.navIconSearchPlaceholder')"
        />

        <RinRow v-if="!searchQuery.trim() || searching" align="center" justify="between" :gap="2">
          <span
            v-if="!searchQuery.trim()"
            class="rin-text nav-picker-caption"
            data-size="xs"
            data-tone="muted"
          >
            {{
              props.targetSlot === "active"
                ? t("adminSettings.navIconActivePickHint")
                : t("adminSettings.navIconSuggestedHint")
            }}
          </span>
          <RinSpinner v-if="searching" size="sm" />
        </RinRow>

        <p v-if="searchError" class="rin-text nav-picker-state" data-size="xs" data-tone="muted">
          {{ t("adminSettings.navIconSearchFailed") }}
        </p>
        <p
          v-else-if="!searching && icons.length === 0"
          class="rin-text nav-picker-state"
          data-size="xs"
          data-tone="muted"
        >
          {{ t("adminSettings.navIconSearchEmpty") }}
        </p>
        <div
          v-else
          class="nav-icon-grid"
          role="listbox"
          :aria-label="t('adminSettings.navIconTabLibrary')"
        >
          <button
            v-for="name in icons"
            :key="name"
            type="button"
            class="nav-icon-cell"
            :title="name"
            :aria-label="name"
            :disabled="Boolean(loadingIcon)"
            @click="handlePickIcon(name)"
          >
            <RinSpinner v-if="loadingIcon === name" size="sm" />
            <img
              v-else
              :src="getIconifyPreviewUrl(name)"
              width="18"
              height="18"
              loading="lazy"
              alt=""
              class="nav-icon-cell-img"
            />
          </button>
        </div>
      </RinColumn>

      <RinColumn v-else :gap="2">
        <RinTextarea
          :model-value="props.value"
          :rows="3"
          :placeholder="t('adminSettings.navIconPlaceholder')"
          :error="customError"
          @update:model-value="handleCustomInput"
        />
        <p v-if="!customError" class="rin-text nav-picker-caption" data-size="xs" data-tone="muted">
          {{ t("adminSettings.navIconHint") }}
        </p>
        <RinRow justify="end">
          <RinButton type="button" variant="secondary" size="sm" @click="open = false">
            {{ t("common.confirm") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinColumn>
  </RinPopover>
</template>

<style src="./nav-icon-picker.less" scoped lang="less" />
