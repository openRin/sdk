<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { OfficialPluginCatalogItemDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
} from "@openrin/ui";
import { BookOpen, Copy, ExternalLink, Github, Plus, X } from "lucide-vue-next";
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    item: OfficialPluginCatalogItemDTO;
    label: string;
    description: string;
    docsUrl: string;
    connected: boolean;
    pendingSpec?: string;
    mutating?: boolean;
  }>(),
  {
    pendingSpec: undefined,
    mutating: false,
  },
);

const emit = defineEmits<{
  add: [item: OfficialPluginCatalogItemDTO];
  cancelPending: [item: OfficialPluginCatalogItemDTO, pendingSpec: string];
  goToDeploy: [];
  openUrl: [url: string];
  copySpec: [spec: string];
}>();

const { t } = useAdminI18n();

const menuItems = computed<RinDropdownMenuItem[]>(() => {
  const items: RinDropdownMenuItem[] = [];
  if (props.pendingSpec) {
    items.push({
      id: "docs",
      label: t("adminModules.openDocs"),
      icon: BookOpen,
      onSelect: () => emit("openUrl", props.docsUrl),
    });
  }
  items.push(
    {
      id: "github",
      label: t("adminModules.openGitHub"),
      icon: ExternalLink,
      onSelect: () => emit("openUrl", props.item.repoUrl),
    },
    {
      id: "copy",
      label: t("adminModules.copyRepoSpec"),
      icon: Copy,
      onSelect: () => emit("copySpec", props.pendingSpec ?? props.item.spec),
    },
  );
  return items;
});
</script>

<template>
  <div class="plugin-row" :data-catalog-id="props.item.id">
    <div class="plugin-main">
      <RinRow :gap="2" align="center" wrap>
        <h3 class="rin-text" data-size="sm" data-weight="semibold">
          {{ props.label }}
        </h3>
        <span v-if="props.item.version" class="plugin-version">v{{ props.item.version }}</span>
        <RinBadge v-if="props.pendingSpec" variant="dot" tone="accent">
          {{ t("adminModules.statePendingDeploy") }}
        </RinBadge>
        <RinBadge v-if="props.item.kind === 'theme'" tone="accent">
          {{ t("adminModules.themeBadge") }}
        </RinBadge>
      </RinRow>

      <p v-if="props.description" class="plugin-desc" :title="props.description">
        {{ props.description }}
      </p>

      <div class="plugin-meta-row">
        <span class="plugin-meta-item">
          <code class="plugin-meta-code">{{ props.item.repo }}</code>
        </span>
      </div>
    </div>

    <RinRow :gap="2" align="center" class="plugin-actions">
      <template v-if="props.connected">
        <RinButton
          v-if="props.pendingSpec"
          variant="secondary"
          size="sm"
          :disabled="props.mutating"
          @click="emit('cancelPending', props.item, props.pendingSpec)"
        >
          <X :size="14" />
          <span>{{ t("adminModules.cancelPendingAdd") }}</span>
        </RinButton>
        <RinButton
          v-else
          variant="secondary"
          size="sm"
          :disabled="props.mutating"
          @click="emit('add', props.item)"
        >
          <Plus :size="14" />
          <span>{{
            props.mutating
              ? t("adminModules.addingOfficialPlugin")
              : t("adminModules.addOfficialPlugin")
          }}</span>
        </RinButton>
      </template>

      <RinButton v-else variant="secondary" size="sm" @click="emit('goToDeploy')">
        <Github :size="14" />
        <span>{{ t("adminModules.configureDeployToInstall") }}</span>
      </RinButton>

      <RinButton
        v-if="!props.pendingSpec"
        variant="ghost"
        size="sm"
        class="plugin-icon-btn"
        :title="t('adminModules.openDocs')"
        :aria-label="t('adminModules.openDocs')"
        @click="emit('openUrl', props.docsUrl)"
      >
        <BookOpen :size="15" />
      </RinButton>

      <RinDropdownMenu :items="menuItems" :aria-label="t('common.moreActions')" />
    </RinRow>
  </div>
</template>

<style src="./module-plugin-row.less" scoped lang="less" />
