<script setup lang="ts">
import { type SettingsFormState, useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinCard, RinColumn, RinRow, RinTextarea } from "@openrin/ui";
import { ChevronDown } from "lucide-vue-next";
import { computed, ref, watch } from "vue";

const MAX_SITE_HEAD_CHARS = 65_536;

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();

const headToggledByUser = ref(false);
const hasSiteHead = computed(() => props.form.siteHead.trim().length > 0);
const headExpanded = ref(hasSiteHead.value);
const headCharCount = computed(() => props.form.siteHead.length);
const headOverLimit = computed(() => headCharCount.value > MAX_SITE_HEAD_CHARS);

watch(hasSiteHead, (configured) => {
  if (configured && !headToggledByUser.value) {
    headExpanded.value = true;
  }
});

function toggleExpanded() {
  headToggledByUser.value = true;
  headExpanded.value = !headExpanded.value;
}
</script>

<template>
  <RinCard variant="elevated" padding="md">
    <button
      type="button"
      class="site-head-toggle"
      :aria-expanded="headExpanded"
      aria-controls="s-head-panel"
      @click="toggleExpanded"
    >
      <RinColumn :gap="1" class="site-head-heading">
        <RinRow align="center" :gap="2" wrap>
          <h2 class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminSettings.siteHeadSection") }}
          </h2>
          <RinBadge v-if="hasSiteHead" tone="accent">
            {{ t("adminSettings.siteHeadConfigured") }}
          </RinBadge>
        </RinRow>
        <span class="rin-text site-head-summary" data-size="xs" data-tone="muted">
          {{ t("adminSettings.siteHeadSummary") }}
        </span>
      </RinColumn>
      <ChevronDown
        :size="16"
        class="site-head-chevron"
        :data-expanded="headExpanded ? 'true' : undefined"
      />
    </button>

    <RinColumn id="s-head-panel" v-show="headExpanded" :gap="2" class="site-head-body">
      <RinTextarea
        id="s-head"
        v-model="props.form.siteHead"
        :rows="6"
        :label="t('adminSettings.siteHead')"
        :placeholder="t('adminSettings.siteHeadPlaceholder')"
        :error="headOverLimit ? t('adminSettings.siteHeadTooLong') : undefined"
        class="site-head-textarea"
      />
      <RinRow align="start" justify="between" :gap="3" wrap class="site-head-meta">
        <span class="rin-text site-head-hint" data-size="xs" data-tone="muted">
          {{ t("adminSettings.siteHeadHint") }}
        </span>
        <span
          class="rin-text site-head-count"
          data-size="xs"
          :data-tone="headOverLimit ? 'danger' : 'muted'"
        >
          {{ headCharCount.toLocaleString() }} / 65,536
        </span>
      </RinRow>
    </RinColumn>
  </RinCard>
</template>

<style scoped lang="less">
.site-head-toggle {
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

.site-head-heading {
  text-align: left;
  min-width: 0;
}

.site-head-summary {
  line-height: 1.45;
}

.site-head-chevron {
  color: var(--rin-text-muted);
  transition: transform var(--rin-motion-fast);
  flex-shrink: 0;

  &[data-expanded="true"] {
    transform: rotate(180deg);
  }
}

.site-head-body {
  padding-top: 1rem;
}

.site-head-textarea :deep(.rin-textarea) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.8125rem;
  line-height: 1.55;
  tab-size: 2;
}

.site-head-meta {
  align-items: baseline;
}

.site-head-hint {
  flex: 1 1 20rem;
  line-height: 1.5;
}

.site-head-count {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .site-head-chevron {
    transition: none;
  }
}
</style>
