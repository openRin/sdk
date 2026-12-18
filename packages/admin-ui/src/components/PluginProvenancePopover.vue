<script setup lang="ts">
import { resolveAdminPluginMeta, useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinColumn, RinPopover, RinRow } from "@openrin/ui";
import { ArrowRight, Puzzle } from "lucide-vue-next";
import { computed, ref } from "vue";
import { useRouter } from "vue-router";

const props = withDefaults(
  defineProps<{
    pluginId: string;
    size?: number;
    align?: "start" | "center" | "end";
    showModulesLink?: boolean;
  }>(),
  {
    size: 14,
    align: "end",
    showModulesLink: true,
  },
);

const router = useRouter();
const { t, tryT, locale } = useAdminI18n();
const open = ref(false);

const meta = computed(() => resolveAdminPluginMeta(props.pluginId, locale.value, tryT));

function openInModules() {
  open.value = false;
  void router.push({ path: "/modules", query: { highlight: props.pluginId } });
}
</script>

<template>
  <span class="rin-provenance-wrap" :data-open="open ? 'true' : undefined" @click.stop>
    <RinPopover v-model:open="open" :align="props.align" :side-offset="6">
      <template #trigger>
        <button
          type="button"
          class="rin-provenance-trigger"
          :aria-label="t('adminProvenance.triggerAria', { name: meta.name })"
          :title="t('adminProvenance.triggerTitle', { name: meta.name })"
        >
          <Puzzle :size="props.size" />
        </button>
      </template>

      <RinColumn :gap="3" class="rin-provenance-card">
        <RinColumn :gap="1">
          <RinRow align="center" justify="between" :gap="2" wrap>
            <span class="rin-text" data-size="sm" data-weight="semibold">{{ meta.name }}</span>
            <RinBadge :tone="meta.builtin ? 'default' : 'accent'">
              {{ meta.builtin ? t("adminModules.builtinBadge") : t("adminModules.communityBadge") }}
            </RinBadge>
          </RinRow>
          <RinRow align="center" :gap="2" wrap>
            <code class="rin-provenance-id">{{ meta.id }}</code>
            <span v-if="meta.version" class="rin-provenance-ver">v{{ meta.version }}</span>
          </RinRow>
        </RinColumn>

        <RinButton
          v-if="props.showModulesLink"
          type="button"
          variant="secondary"
          size="sm"
          class="rin-provenance-link"
          @click="openInModules"
        >
          <span>{{ t("adminProvenance.viewInModules") }}</span>
          <ArrowRight :size="13" />
        </RinButton>
      </RinColumn>
    </RinPopover>
  </span>
</template>

<style scoped lang="less">
.rin-provenance-wrap {
  display: inline-flex;
  align-items: center;
}

.rin-provenance-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  padding: 0;
  border: 0;
  border-radius: var(--rin-radius-sm);
  background: transparent;
  color: var(--rin-text-muted);
  cursor: pointer;
  transition:
    background-color var(--rin-motion-fast),
    color var(--rin-motion-fast);

  &:hover,
  &:focus-visible {
    background: var(--rin-surface-muted);
    color: var(--rin-text);
    outline: none;
  }
}

.rin-provenance-card {
  min-width: 14rem;
  max-width: 17.5rem;
}

.rin-provenance-id,
.rin-provenance-ver {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.75rem;
  color: var(--rin-text-muted);
}

.rin-provenance-link {
  width: 100%;
  justify-content: space-between;
}
</style>
