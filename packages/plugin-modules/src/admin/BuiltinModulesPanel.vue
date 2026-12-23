<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { PluginRuntimeInfoDTO } from "@openrin/contracts";
import { RinButton, RinCard, RinEmptyState, RinRow } from "@openrin/ui";
import { Package, Search } from "lucide-vue-next";
import ModulePluginRow from "./ModulePluginRow.vue";

const props = defineProps<{
  plugins: readonly PluginRuntimeInfoDTO[];
  trimmedSearch: string;
  otherTabMatchCount: number;
  saving: boolean;
  themesModuleEnabled: boolean;
  highlightedPluginId: string | null;
  getPluginLabel: (plugin: PluginRuntimeInfoDTO) => string;
  getPluginDescription: (plugin: PluginRuntimeInfoDTO) => string;
  getPluginSettingsSlotId: (id: string) => string | undefined;
  findFallbackTheme: (plugin: PluginRuntimeInfoDTO) => PluginRuntimeInfoDTO | null;
}>();

const emit = defineEmits<{
  toggle: [id: string];
  disable: [plugin: PluginRuntimeInfoDTO];
  disableTheme: [plugin: PluginRuntimeInfoDTO];
  configure: [plugin: PluginRuntimeInfoDTO];
  openSettings: [slotId: string];
  purge: [id: string, name: string];
  activateTheme: [plugin: PluginRuntimeInfoDTO];
  manageTheme: [];
  clearSearch: [];
  switchTab: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinCard v-if="props.plugins.length > 0" variant="elevated" padding="none">
    <div class="plugin-list">
      <ModulePluginRow
        v-for="plugin in props.plugins"
        :key="plugin.id"
        :plugin="plugin"
        :label="props.getPluginLabel(plugin)"
        :description="props.getPluginDescription(plugin)"
        :saving="props.saving"
        :settings-slot-id="plugin.enabled ? props.getPluginSettingsSlotId(plugin.id) : undefined"
        :highlighted="props.highlightedPluginId === plugin.id"
        :can-disable-theme="
          plugin.kind === 'theme' && plugin.enabled && Boolean(props.findFallbackTheme(plugin))
        "
        :show-manage-theme="props.themesModuleEnabled"
        @toggle="emit('toggle', $event)"
        @disable="emit('disable', $event)"
        @disable-theme="emit('disableTheme', $event)"
        @configure="emit('configure', $event)"
        @open-settings="emit('openSettings', $event)"
        @purge="(id, name) => emit('purge', id, name)"
        @activate-theme="emit('activateTheme', $event)"
        @manage-theme="emit('manageTheme')"
      />
    </div>
  </RinCard>

  <RinCard v-else variant="elevated" padding="md">
    <RinEmptyState
      v-if="props.trimmedSearch"
      :icon="Search"
      :title="t('adminModules.searchEmptyTitle')"
      :description="t('adminModules.searchEmptyDesc', { query: props.trimmedSearch })"
    >
      <template #action>
        <RinRow :gap="2" align="center" wrap justify="center">
          <RinButton size="sm" variant="secondary" @click="emit('clearSearch')">
            {{ t("adminModules.clearSearch") }}
          </RinButton>
          <RinButton
            v-if="props.otherTabMatchCount > 0"
            size="sm"
            variant="primary"
            @click="emit('switchTab')"
          >
            {{
              t("adminModules.searchFoundInOtherTab", {
                count: props.otherTabMatchCount,
                tab: t("adminModules.tabCommunity"),
              })
            }}
          </RinButton>
        </RinRow>
      </template>
    </RinEmptyState>

    <RinEmptyState v-else :icon="Package" :title="t('adminModules.searchEmptyTitle')" />
  </RinCard>
</template>

<style src="./modules-page.less" scoped lang="less" />
