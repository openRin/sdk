<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { classifyNavIcon } from "@openrin/contracts";
import { RinButton, RinColumn, RinRow, toast } from "@openrin/ui";
import { Image, Plus } from "lucide-vue-next";
import { computed, ref } from "vue";
import NavIconPickerPopover from "./NavIconPickerPopover.vue";
import { getNavIconPreviewSrc } from "./nav-helpers.ts";

const icon = defineModel<string>("icon", { default: "" });
const activeIcon = defineModel<string>("activeIcon", { default: "" });

const props = defineProps<{
  iconError?: string;
  activeIconError?: string;
}>();

const { t } = useAdminI18n();

const defaultPickerOpen = ref(false);
const activePickerOpen = ref(false);

const classifiedIcon = computed(() => classifyNavIcon(icon.value));
const classifiedActiveIcon = computed(() =>
  classifiedIcon.value ? classifyNavIcon(activeIcon.value) : null,
);
const hasValidIcon = computed(() => classifiedIcon.value !== null);
const hasAnyIconInput = computed(() => icon.value.trim().length > 0);
const hasActiveInput = computed(() => activeIcon.value.trim().length > 0);
const iconPreviewSrc = computed(() => getNavIconPreviewSrc(icon.value));
const activeIconPreviewSrc = computed(() => getNavIconPreviewSrc(activeIcon.value));
const isDefaultCurrentColorSvg = computed(
  () => classifiedIcon.value?.kind === "svg" && /\bcurrentColor\b/i.test(classifiedIcon.value.svg),
);
const isActiveCurrentColorSvg = computed(
  () =>
    classifiedActiveIcon.value?.kind === "svg" &&
    /\bcurrentColor\b/i.test(classifiedActiveIcon.value.svg),
);
const displayError = computed(() => props.iconError || props.activeIconError);

function handleSelectPair(payload: { icon: string; activeIcon?: string }) {
  icon.value = payload.icon;
  activeIcon.value = payload.activeIcon ?? "";
  if (payload.activeIcon) {
    toast.success(t("adminSettings.navIconAutoPaired"));
  }
}

function handleSelectDefaultSingle(payload: { value: string }) {
  icon.value = payload.value;
}

function handleSelectActiveSingle(payload: { value: string }) {
  activeIcon.value = payload.value;
}

function clearAllIcons() {
  icon.value = "";
  activeIcon.value = "";
}
</script>

<template>
  <RinColumn :gap="1">
    <span class="rin-field-label">{{ t("adminSettings.navIconLabel") }}</span>

    <RinRow align="center" justify="between" :gap="3" class="nav-icon-row">
      <RinRow align="center" :gap="2" class="nav-icon-previews">
        <RinColumn :gap="1" align="center" class="nav-icon-slot">
          <span
            class="nav-icon-tile"
            :data-empty="iconPreviewSrc ? undefined : 'true'"
            aria-hidden="true"
          >
            <img
              v-if="iconPreviewSrc"
              :src="iconPreviewSrc"
              alt=""
              :class="['nav-icon-tile-img', isDefaultCurrentColorSvg && 'nav-icon-tile-img--svg']"
            />
            <Image v-else :size="15" class="nav-icon-placeholder" />
          </span>
          <span v-if="hasActiveInput" class="nav-icon-slot-label">
            {{ t("adminSettings.navIconDefaultBadge") }}
          </span>
        </RinColumn>

        <RinColumn v-if="hasActiveInput" :gap="1" align="center" class="nav-icon-slot">
          <span class="nav-icon-tile nav-icon-tile--active" aria-hidden="true">
            <img
              v-if="activeIconPreviewSrc"
              :src="activeIconPreviewSrc"
              alt=""
              :class="['nav-icon-tile-img', isActiveCurrentColorSvg && 'nav-icon-tile-img--svg']"
            />
            <Image v-else :size="15" class="nav-icon-placeholder" />
          </span>
          <span class="nav-icon-slot-label">{{ t("adminSettings.navIconActiveBadge") }}</span>
        </RinColumn>

        <span
          v-if="!hasAnyIconInput"
          class="rin-text nav-icon-empty-text"
          data-size="xs"
          data-tone="muted"
        >
          {{ t("adminSettings.navIconUnset") }}
        </span>
      </RinRow>

      <RinRow align="center" :gap="1" class="nav-icon-actions">
        <NavIconPickerPopover
          v-model:open="defaultPickerOpen"
          target-slot="default"
          :value="icon"
          :error="props.iconError"
          :aria-label="hasAnyIconInput ? t('adminSettings.navIconChange') : t('adminSettings.navIconChoose')"
          align="end"
          @select-pair="handleSelectPair"
          @select-single="handleSelectDefaultSingle"
        >
          <template #trigger="{ triggerAttrs }">
            <RinButton type="button" variant="secondary" size="sm" v-bind="triggerAttrs">
              {{ hasAnyIconInput ? t("adminSettings.navIconChange") : t("adminSettings.navIconChoose") }}
            </RinButton>
          </template>
        </NavIconPickerPopover>

        <RinButton
          v-if="hasAnyIconInput"
          type="button"
          variant="ghost"
          size="sm"
          @click="clearAllIcons"
        >
          {{ t("adminSettings.navIconClear") }}
        </RinButton>
      </RinRow>
    </RinRow>

    <RinRow v-if="hasValidIcon" align="center" :gap="3" class="nav-active-controls">
      <NavIconPickerPopover
        v-model:open="activePickerOpen"
        target-slot="active"
        :value="activeIcon"
        :error="props.activeIconError"
        :aria-label="hasActiveInput ? t('adminSettings.navIconChangeActive') : t('adminSettings.navIconSetActive')"
        align="start"
        @select-single="handleSelectActiveSingle"
      >
        <template #trigger="{ triggerAttrs }">
          <button type="button" class="nav-active-link" v-bind="triggerAttrs">
            <Plus v-if="!hasActiveInput" :size="13" />
            <span>
              {{
                hasActiveInput
                  ? t("adminSettings.navIconChangeActive")
                  : t("adminSettings.navIconSetActive")
              }}
            </span>
          </button>
        </template>
      </NavIconPickerPopover>

      <button
        v-if="hasActiveInput"
        type="button"
        class="nav-active-link nav-active-link--muted"
        @click="activeIcon = ''"
      >
        {{ t("adminSettings.navIconClearActive") }}
      </button>
    </RinRow>

    <p v-if="displayError" class="rin-field-error">{{ displayError }}</p>
  </RinColumn>
</template>

<style src="./nav-icon-picker.less" scoped lang="less" />
