<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { PluginRuntimeInfoDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
} from "@openrin/ui";
import {
  BookOpen,
  ExternalLink,
  Palette,
  PowerOff,
  Settings,
  Settings2,
  Trash2,
} from "lucide-vue-next";
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    plugin: PluginRuntimeInfoDTO;
    label: string;
    description: string;
    saving: boolean;
    settingsSlotId?: string;
    highlighted?: boolean;
    canDisableTheme?: boolean;
    showManageTheme?: boolean;
    docsUrl?: string;
    repoUrl?: string;
    canRemoveFromDeploy?: boolean;
  }>(),
  { highlighted: false, canDisableTheme: false, showManageTheme: true, canRemoveFromDeploy: false },
);

const emit = defineEmits<{
  toggle: [id: string];
  disable: [plugin: PluginRuntimeInfoDTO];
  disableTheme: [plugin: PluginRuntimeInfoDTO];
  configure: [plugin: PluginRuntimeInfoDTO];
  openSettings: [slotId: string];
  purge: [id: string, name: string];
  activateTheme: [plugin: PluginRuntimeInfoDTO];
  manageTheme: [];
  openUrl: [url: string];
  removeFromDeploy: [plugin: PluginRuntimeInfoDTO];
}>();

const { t } = useAdminI18n();

const stateTone = computed(() => {
  if (props.plugin.state === "active") return "success";
  if (props.plugin.state === "pending") return "warning";
  if (props.plugin.state === "failed") return "danger";
  return "muted";
});

const stateLabel = computed(() => {
  if (props.plugin.state === "active") return t("adminModules.stateActive");
  if (props.plugin.state === "pending") return t("adminModules.statePending");
  if (props.plugin.state === "failed") return t("adminModules.stateFailed");
  return t("adminModules.stateDisabled");
});

const menuItems = computed<RinDropdownMenuItem[]>(() => {
  const items: RinDropdownMenuItem[] = [];
  if (props.plugin.kind === "theme") {
    if (props.plugin.enabled && props.canDisableTheme) {
      items.push({
        id: "disable",
        label: t("common.disable"),
        icon: PowerOff,
        tone: "danger",
        disabled: props.saving,
        onSelect: () => emit("disableTheme", props.plugin),
      });
    }
  } else {
    if (props.plugin.enabled && props.plugin.configSchema.length > 0) {
      items.push({
        id: "configure",
        label: t("adminModules.configure"),
        icon: Settings2,
        disabled: props.saving,
        onSelect: () => emit("configure", props.plugin),
      });
    }
    if (props.plugin.enabled && !props.plugin.locked) {
      items.push({
        id: "disable",
        label: t("common.disable"),
        icon: PowerOff,
        tone: "danger",
        disabled: props.saving,
        onSelect: () => emit("disable", props.plugin),
      });
    }
  }
  if (props.docsUrl) {
    items.push({
      id: "docs",
      label: t("adminModules.openDocs"),
      icon: BookOpen,
      onSelect: () => emit("openUrl", props.docsUrl!),
    });
  }
  if (props.repoUrl) {
    items.push({
      id: "github",
      label: t("adminModules.openGitHub"),
      icon: ExternalLink,
      onSelect: () => emit("openUrl", props.repoUrl!),
    });
  }
  if (props.canRemoveFromDeploy) {
    items.push({
      id: "remove-deploy",
      label: t("adminModules.removeFromDeploy"),
      icon: Trash2,
      tone: "danger",
      disabled: props.saving,
      onSelect: () => emit("removeFromDeploy", props.plugin),
    });
  }
  return items;
});
</script>

<template>
  <div
    class="plugin-row"
    :data-plugin-id="props.plugin.id"
    :data-highlighted="props.highlighted ? 'true' : undefined"
  >
    <div class="plugin-main">
      <RinRow :gap="2" align="center" wrap>
        <h3 class="rin-text" data-size="sm" data-weight="semibold">
          {{ props.label }}
        </h3>
        <span v-if="props.plugin.version" class="plugin-version">v{{ props.plugin.version }}</span>
        <RinBadge variant="dot" :tone="stateTone">{{ stateLabel }}</RinBadge>
        <RinBadge v-if="props.plugin.kind === 'theme'" tone="accent">
          {{ t("adminModules.themeBadge") }}
        </RinBadge>
        <RinBadge v-else-if="props.plugin.community" tone="accent">
          {{ t("adminModules.communityBadge") }}
        </RinBadge>
      </RinRow>

      <p v-if="props.description" class="plugin-desc" :title="props.description">
        {{ props.description }}
      </p>

      <div
        v-if="
          props.plugin.providedServices.length > 0 ||
          props.plugin.requiredServices.length > 0 ||
          props.plugin.optionalServices.length > 0 ||
          props.plugin.ownedTables.length > 0
        "
        class="plugin-meta-row"
      >
        <span v-if="props.plugin.providedServices.length > 0" class="plugin-meta-item">
          <span class="plugin-meta-label">{{ t("adminModules.providesLabel") }}:</span>
          <code class="plugin-meta-code">{{ props.plugin.providedServices.join(", ") }}</code>
        </span>
        <span v-if="props.plugin.requiredServices.length > 0" class="plugin-meta-item">
          <span class="plugin-meta-label">{{ t("adminModules.requiresLabel") }}:</span>
          <code class="plugin-meta-code">{{ props.plugin.requiredServices.join(", ") }}</code>
        </span>
        <span v-if="props.plugin.optionalServices.length > 0" class="plugin-meta-item">
          <span class="plugin-meta-label">{{ t("adminModules.optionalLabel") }}:</span>
          <code class="plugin-meta-code">{{ props.plugin.optionalServices.join(", ") }}</code>
        </span>
        <span v-if="props.plugin.ownedTables.length > 0" class="plugin-meta-item">
          <span class="plugin-meta-label">{{ t("adminModules.tablesLabel") }}:</span>
          <span class="plugin-meta-num">{{ props.plugin.ownedTables.length }}</span>
        </span>
      </div>

      <p v-if="props.plugin.error" class="plugin-error-text">
        {{ props.plugin.error }}
      </p>
    </div>

    <RinRow :gap="2" align="center" class="plugin-actions">
      <template v-if="props.plugin.kind === 'theme'">
        <RinButton
          v-if="!props.plugin.enabled"
          variant="primary"
          size="sm"
          :disabled="props.saving"
          @click="emit('activateTheme', props.plugin)"
        >
          {{ t("common.enable") }}
        </RinButton>
        <RinButton
          v-if="props.showManageTheme"
          variant="secondary"
          size="sm"
          :disabled="props.saving"
          @click="emit('manageTheme')"
        >
          <Palette :size="14" />
          <span>{{ t("adminModules.manageTheme") }}</span>
        </RinButton>
        <RinButton
          v-if="props.plugin.enabled && props.settingsSlotId"
          variant="ghost"
          size="sm"
          class="plugin-icon-btn"
          :disabled="props.saving"
          :title="t('adminModules.goToSettings')"
          :aria-label="t('adminModules.goToSettings')"
          @click="emit('openSettings', props.settingsSlotId)"
        >
          <Settings :size="15" />
        </RinButton>
        <RinDropdownMenu
          v-if="menuItems.length > 0"
          :items="menuItems"
          :aria-label="t('common.moreActions')"
        />
      </template>
      <template v-else>
        <RinButton
          v-if="!props.plugin.enabled && props.plugin.configSchema.length > 0"
          variant="secondary"
          size="sm"
          :disabled="props.saving"
          @click="emit('configure', props.plugin)"
        >
          <Settings2 :size="14" />
          <span>{{ t("adminModules.configure") }}</span>
        </RinButton>
        <RinButton
          v-if="!props.plugin.enabled"
          variant="primary"
          size="sm"
          :disabled="props.saving"
          @click="emit('toggle', props.plugin.id)"
        >
          {{ t("common.enable") }}
        </RinButton>
        <RinButton
          v-if="!props.plugin.enabled && !props.plugin.locked"
          variant="ghost"
          size="sm"
          :disabled="props.saving"
          :title="t('adminModules.purgeAction')"
          :aria-label="t('adminModules.purgeAction')"
          @click="emit('purge', props.plugin.id, props.label)"
        >
          <Trash2 :size="14" />
        </RinButton>
        <RinButton
          v-if="props.plugin.enabled && props.settingsSlotId"
          variant="ghost"
          size="sm"
          class="plugin-icon-btn"
          :disabled="props.saving"
          :title="t('adminModules.goToSettings')"
          :aria-label="t('adminModules.goToSettings')"
          @click="emit('openSettings', props.settingsSlotId)"
        >
          <Settings :size="15" />
        </RinButton>
        <RinDropdownMenu
          v-if="props.plugin.enabled && !props.plugin.locked"
          :items="menuItems"
          :aria-label="t('common.moreActions')"
        />
        <template v-else>
          <RinButton
            v-if="props.plugin.enabled && props.plugin.locked && props.plugin.configSchema.length > 0"
            variant="secondary"
            size="sm"
            :disabled="props.saving"
            @click="emit('configure', props.plugin)"
          >
            <Settings2 :size="14" />
            <span>{{ t("adminModules.configure") }}</span>
          </RinButton>
          <RinDropdownMenu
            v-if="menuItems.length > 0"
            :items="menuItems"
            :aria-label="t('common.moreActions')"
          />
        </template>
      </template>
    </RinRow>
  </div>
</template>

<style src="./module-plugin-row.less" scoped lang="less" />
