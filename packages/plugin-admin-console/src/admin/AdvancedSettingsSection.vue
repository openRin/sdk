<script setup lang="ts">
import { type SettingsFormState, useAdminI18n } from "@openrin/admin-runtime";
import { RinCard, RinColumn, RinTextarea } from "@openrin/ui";
import { ChevronDown } from "lucide-vue-next";
import { ref } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();
const advancedExpanded = ref(true);
</script>

<template>
  <RinCard variant="elevated" padding="md">
    <button
      type="button"
      class="admin-advanced-toggle"
      :aria-expanded="advancedExpanded"
      @click="advancedExpanded = !advancedExpanded"
    >
      <RinColumn :gap="0" class="admin-advanced-heading">
        <span class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminSettings.advancedSection") }}
        </span>
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminSettings.advancedToggleHint") }}
        </span>
      </RinColumn>
      <ChevronDown
        :size="16"
        class="admin-advanced-chevron"
        :data-expanded="advancedExpanded ? 'true' : undefined"
      />
    </button>

    <RinColumn v-show="advancedExpanded" :gap="3" class="admin-advanced-body">
      <RinTextarea
        id="s-cors"
        v-model="props.form.corsOriginsText"
        :label="t('adminSettings.corsOrigins')"
        :rows="2"
        :placeholder="t('adminSettings.corsPlaceholder')"
        class="admin-mono-textarea"
      />
    </RinColumn>
  </RinCard>
</template>

<style scoped lang="less">
.admin-advanced-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--rin-text);
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--rin-accent);
    outline-offset: 4px;
    border-radius: var(--rin-radius-sm);
  }
}

.admin-advanced-heading {
  text-align: left;
}

.admin-advanced-chevron {
  color: var(--rin-text-muted);
  transition: transform var(--rin-motion-fast);
  flex-shrink: 0;

  &[data-expanded="true"] {
    transform: rotate(180deg);
  }
}

.admin-advanced-body {
  padding-top: 0.75rem;
}
</style>
