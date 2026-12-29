<script setup lang="ts">
import {
  ensureAdminPluginMetaLoaded,
  resolveAdminPluginMeta,
  sessionState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinColumn, RinPopover, RinRow } from "@openrin/ui";
import { ArrowRight, Puzzle } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

const props = withDefaults(
  defineProps<{
    pluginId: string;
    variant?: "icon" | "inline";
    size?: number;
    align?: "start" | "center" | "end";
    showModulesLink?: boolean;
  }>(),
  {
    variant: "icon",
    size: 14,
    align: "end",
    showModulesLink: true,
  },
);

const router = useRouter();
const { t, tryT, locale } = useAdminI18n();
const open = ref(false);

const meta = computed(() => resolveAdminPluginMeta(props.pluginId, locale.value, tryT));

function maybeLoadPluginMeta() {
  if (sessionState.user?.role === "admin") {
    void ensureAdminPluginMetaLoaded();
  }
}

watch(open, (isOpen) => {
  if (isOpen) maybeLoadPluginMeta();
});

function openInModules() {
  open.value = false;
  void router.push({ path: "/modules", query: { highlight: props.pluginId } });
}
</script>

<template>
  <span
    class="rin-provenance-wrap"
    :data-open="open ? 'true' : undefined"
    @click.stop
    @mouseenter="maybeLoadPluginMeta"
    @focusin="maybeLoadPluginMeta"
  >
    <RinPopover
      v-model:open="open"
      :align="props.align"
      :side-offset="6"
      :aria-label="t('adminProvenance.triggerAria', { name: meta.name })"
    >
      <template #trigger="{ triggerAttrs }">
        <button
          type="button"
          class="rin-provenance-trigger"
          v-bind="triggerAttrs"
          :data-variant="props.variant"
          :data-open="open ? 'true' : undefined"
          :aria-label="t('adminProvenance.triggerAria', { name: meta.name })"
          :title="props.variant === 'icon' ? t('adminProvenance.triggerTitle', { name: meta.name }) : undefined"
        >
          <Puzzle :size="props.size" class="rin-provenance-icon" />
          <span v-if="props.variant === 'inline'" class="rin-provenance-label">
            {{ t("adminProvenance.providedBy", { name: meta.name }) }}
          </span>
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
  max-width: 100%;
}

.rin-provenance-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--rin-radius-sm);
  background: transparent;
  color: var(--rin-text-muted);
  cursor: pointer;
  transition:
    background-color var(--rin-motion-fast),
    color var(--rin-motion-fast),
    opacity var(--rin-motion-fast);

  &:focus-visible {
    outline: 1.5px solid var(--rin-accent);
    outline-offset: 1px;
  }

  &[data-variant="icon"] {
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;

    &:hover,
    &:focus-visible,
    &[data-open="true"] {
      background: var(--rin-surface-muted);
      color: var(--rin-text);
    }
  }

  &[data-variant="inline"] {
    gap: 0.3125rem;
    padding: 0.25rem 0.5rem;
    font-size: 0.75rem;
    line-height: 1.25;
    max-width: 100%;
    opacity: 0.62;

    &:hover,
    &:focus-visible,
    &[data-open="true"] {
      opacity: 1;
      color: var(--rin-text);
      background: color-mix(in srgb, var(--rin-border) 50%, var(--rin-surface-muted));
    }
  }
}

.rin-provenance-icon {
  flex-shrink: 0;
}

.rin-provenance-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
