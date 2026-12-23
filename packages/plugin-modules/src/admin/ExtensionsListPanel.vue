<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { OfficialPluginCatalogItemDTO, PluginRuntimeInfoDTO } from "@openrin/contracts";
import { RinButton, RinCallout, RinCard, RinColumn, RinEmptyState, RinRow } from "@openrin/ui";
import { Github, Package, RefreshCw, Rocket, Search } from "lucide-vue-next";
import ModulePluginRow from "./ModulePluginRow.vue";
import OfficialPluginRow from "./OfficialPluginRow.vue";
import {
  type ExtensionFilter,
  normalizeRepoKey,
  type UnifiedExtensionEntry,
} from "./official-catalog-helpers.ts";

const props = defineProps<{
  entries: UnifiedExtensionEntry[];
  filter: ExtensionFilter;
  trimmedSearch: string;
  otherTabMatchCount: number;
  saving: boolean;
  themesModuleEnabled: boolean;
  highlightedPluginId: string | null;
  connected: boolean;
  hasPendingDeploy: boolean;
  deployingQuick: boolean;
  catalogError: string | null;
  catalogLoading: boolean;
  mutatingRepoKey: string | null;
  getPluginLabel: (plugin: PluginRuntimeInfoDTO) => string;
  getPluginDescription: (plugin: PluginRuntimeInfoDTO) => string;
  getPluginSettingsSlotId: (id: string) => string | undefined;
  getCatalogLabel: (item: OfficialPluginCatalogItemDTO) => string;
  getCatalogDescription: (item: OfficialPluginCatalogItemDTO) => string;
  getDocsUrl: (docsPath: string) => string;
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
  openUrl: [url: string];
  addOfficial: [item: OfficialPluginCatalogItemDTO];
  cancelPending: [item: OfficialPluginCatalogItemDTO, pendingSpec: string];
  removeFromDeploy: [plugin: PluginRuntimeInfoDTO, deploySpec: string];
  copySpec: [spec: string];
  retryCatalog: [];
  deployNow: [];
  goToDeploy: [];
  clearSearch: [];
  switchTab: [];
  resetFilter: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinColumn :gap="3">
    <RinCallout
      v-if="props.hasPendingDeploy"
      tone="info"
      compact
      :description="t('adminModules.pendingDeployBanner')"
    >
      <template #title>
        <span class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminPlugins.pendingBadge") }}
        </span>
      </template>
      <template #actions>
        <RinButton size="sm" variant="secondary" @click="emit('goToDeploy')">
          {{ t("adminModules.viewDeploy") }}
        </RinButton>
        <RinButton
          size="sm"
          variant="primary"
          :disabled="props.deployingQuick"
          @click="emit('deployNow')"
        >
          <Rocket :size="14" />
          <span>{{
            props.deployingQuick ? t("adminPlugins.deploying") : t("adminPlugins.deployNow")
          }}</span>
        </RinButton>
      </template>
    </RinCallout>

    <RinCallout
      v-if="props.catalogError"
      tone="warning"
      compact
      :description="t('adminModules.officialCatalogLoadError', { error: props.catalogError })"
    >
      <template #actions>
        <RinButton
          size="sm"
          variant="secondary"
          :disabled="props.catalogLoading"
          @click="emit('retryCatalog')"
        >
          <RefreshCw :size="14" :class="{ 'plugin-spin': props.catalogLoading }" />
          <span>{{ t("adminModules.retry") }}</span>
        </RinButton>
      </template>
    </RinCallout>

    <RinCard v-if="props.entries.length > 0" variant="elevated" padding="none">
      <div class="plugin-list">
        <template
          v-for="entry in props.entries"
          :key="entry.kind === 'installed' ? `in:${entry.plugin.id}` : `cat:${entry.item.id}`"
        >
          <ModulePluginRow
            v-if="entry.kind === 'installed'"
            :plugin="entry.plugin"
            :label="props.getPluginLabel(entry.plugin)"
            :description="props.getPluginDescription(entry.plugin)"
            :saving="props.saving || props.mutatingRepoKey !== null"
            :settings-slot-id="
              entry.plugin.enabled ? props.getPluginSettingsSlotId(entry.plugin.id) : undefined
            "
            :highlighted="props.highlightedPluginId === entry.plugin.id"
            :can-disable-theme="
              entry.plugin.kind === 'theme' &&
              entry.plugin.enabled &&
              Boolean(props.findFallbackTheme(entry.plugin))
            "
            :show-manage-theme="props.themesModuleEnabled"
            :docs-url="entry.catalogItem ? props.getDocsUrl(entry.catalogItem.docsPath) : undefined"
            :repo-url="entry.catalogItem?.repoUrl"
            :can-remove-from-deploy="Boolean(props.connected && entry.deploySpec)"
            @toggle="emit('toggle', $event)"
            @disable="emit('disable', $event)"
            @disable-theme="emit('disableTheme', $event)"
            @configure="emit('configure', $event)"
            @open-settings="emit('openSettings', $event)"
            @purge="(id, name) => emit('purge', id, name)"
            @activate-theme="emit('activateTheme', $event)"
            @manage-theme="emit('manageTheme')"
            @open-url="emit('openUrl', $event)"
            @remove-from-deploy="
              (plugin) => entry.deploySpec && emit('removeFromDeploy', plugin, entry.deploySpec)
            "
          />
          <OfficialPluginRow
            v-else
            :item="entry.item"
            :label="props.getCatalogLabel(entry.item)"
            :description="props.getCatalogDescription(entry.item)"
            :docs-url="props.getDocsUrl(entry.item.docsPath)"
            :connected="props.connected"
            :pending-spec="entry.pendingSpec"
            :mutating="props.mutatingRepoKey === normalizeRepoKey(entry.item.repo)"
            @add="emit('addOfficial', $event)"
            @cancel-pending="(item, spec) => emit('cancelPending', item, spec)"
            @go-to-deploy="emit('goToDeploy')"
            @open-url="emit('openUrl', $event)"
            @copy-spec="emit('copySpec', $event)"
          />
        </template>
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
                  tab: t("adminModules.tabBuiltin"),
                })
              }}
            </RinButton>
          </RinRow>
        </template>
      </RinEmptyState>

      <RinEmptyState
        v-else-if="props.filter === 'installed'"
        :icon="Package"
        :title="t('adminModules.emptyInstalledExtensionsTitle')"
        :description="t('adminModules.emptyInstalledExtensionsDesc')"
      >
        <template #action>
          <RinButton size="sm" variant="secondary" @click="emit('resetFilter')">
            {{ t("adminModules.showAllExtensions") }}
          </RinButton>
        </template>
      </RinEmptyState>

      <RinEmptyState
        v-else-if="props.filter === 'available'"
        :icon="Package"
        :title="t('adminModules.emptyAvailableExtensionsTitle')"
        :description="t('adminModules.emptyAvailableExtensionsDesc')"
      >
        <template #action>
          <RinButton size="sm" variant="secondary" @click="emit('resetFilter')">
            {{ t("adminModules.showAllExtensions") }}
          </RinButton>
        </template>
      </RinEmptyState>

      <RinEmptyState
        v-else
        :icon="Package"
        :title="t('adminModules.emptyCommunityTitle')"
        :description="t('adminModules.emptyCommunityDesc')"
      >
        <template #action>
          <RinButton size="sm" variant="primary" @click="emit('goToDeploy')">
            <Github :size="14" />
            <span>{{ t("adminModules.managePluginsBtn") }}</span>
          </RinButton>
        </template>
      </RinEmptyState>
    </RinCard>
  </RinColumn>
</template>

<style src="./modules-page.less" scoped lang="less" />
