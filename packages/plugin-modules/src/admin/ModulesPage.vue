<script setup lang="ts">
import { AdminSkeleton } from "@openrin/admin-ui";
import { RinBadge, RinButton, RinColumn, RinInput, RinRow } from "@openrin/ui";
import { Trash2 } from "lucide-vue-next";
import { ref, watch } from "vue";
import BuiltinModulesPanel from "./BuiltinModulesPanel.vue";
import ExtensionsListPanel from "./ExtensionsListPanel.vue";
import OrphanPluginsDialog from "./OrphanPluginsDialog.vue";
import PluginConfigDialog from "./PluginConfigDialog.vue";
import PluginDeployPanel from "./PluginDeployPanel.vue";
import PluginPurgeDialog from "./PluginPurgeDialog.vue";
import { useModulesPage } from "./use-modules-page.ts";

const {
  t,
  router,
  orphans,
  loading,
  saving,
  activeTab,
  searchQuery,
  configDialogOpen,
  activeConfigPlugin,
  purgeDialogOpen,
  activePurgeId,
  activePurgeName,
  highlightedPluginId,
  builtinPlugins,
  communityPlugins,
  themesModuleEnabled,
  trimmedSearch,
  filteredPlugins,
  unifiedExtensions,
  otherTabMatchCount,
  manageBadgeMeta,
  extensions,
  getPluginLabel,
  getPluginDescription,
  getPluginSettingsSlotId,
  openPluginSettings,
  refreshAll,
  toggleModule,
  confirmDisableModule,
  openConfig,
  openPurge,
  findFallbackTheme,
  activateTheme,
  confirmDisableTheme,
  setTab,
  handleDeployStatusChange,
  switchToOtherTab,
} = useModulesPage();

const orphansDialogOpen = ref(false);
watch(orphans, (next) => {
  if (next.length === 0) orphansDialogOpen.value = false;
});
</script>

<template>
  <RinColumn :gap="4">
    <AdminSkeleton v-if="loading && activeTab !== 'deploy'" variant="list" />

    <template v-else>
      <RinRow :gap="3" align="center" justify="between" wrap>
        <div class="modules-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="modules-tab"
            :aria-selected="activeTab === 'builtin'"
            :data-active="activeTab === 'builtin'"
            @click="setTab('builtin')"
          >
            <span>{{ t("adminModules.tabBuiltin") }}</span>
            <RinBadge
              v-if="!loading && builtinPlugins.length > 0"
              variant="counter"
              :tone="activeTab === 'builtin' ? 'accent' : 'muted'"
            >
              {{ builtinPlugins.length }}
            </RinBadge>
          </button>
          <button
            type="button"
            role="tab"
            class="modules-tab"
            :aria-selected="activeTab === 'community'"
            :data-active="activeTab === 'community'"
            @click="setTab('community')"
          >
            <span>{{ t("adminModules.tabCommunity") }}</span>
            <RinBadge
              v-if="!loading && communityPlugins.length > 0"
              variant="counter"
              :tone="activeTab === 'community' ? 'accent' : 'muted'"
            >
              {{ communityPlugins.length }}
            </RinBadge>
          </button>
          <button
            type="button"
            role="tab"
            class="modules-tab"
            :aria-selected="activeTab === 'deploy'"
            :data-active="activeTab === 'deploy'"
            @click="setTab('deploy')"
          >
            <span>{{ t("adminModules.tabDeploy") }}</span>
            <RinBadge v-if="manageBadgeMeta" variant="dot" :tone="manageBadgeMeta.tone">
              {{ manageBadgeMeta.label }}
            </RinBadge>
          </button>
        </div>

        <RinRow
          v-if="activeTab !== 'deploy'"
          :gap="2"
          align="center"
          wrap
          class="modules-toolbar-right"
        >
          <RinButton
            v-if="orphans.length > 0"
            type="button"
            variant="secondary"
            size="sm"
            @click="orphansDialogOpen = true"
          >
            <Trash2 :size="14" />
            <span>{{ t("adminModules.orphanedTitle") }}</span>
            <RinBadge variant="counter" tone="warning">{{ orphans.length }}</RinBadge>
          </RinButton>
          <div
            v-if="activeTab === 'community'"
            class="modules-filters"
            role="tablist"
            :aria-label="t('adminModules.tabCommunity')"
          >
            <button
              v-for="opt in (['all', 'installed', 'available'] as const)"
              :key="opt"
              type="button"
              role="tab"
              class="modules-filter-btn"
              :aria-selected="extensions.extensionFilter.value === opt"
              :data-active="extensions.extensionFilter.value === opt"
              @click="extensions.extensionFilter.value = opt"
            >
              {{
                opt === "all"
                  ? t("adminModules.filterAll")
                  : opt === "installed"
                    ? t("adminModules.filterInstalled")
                    : t("adminModules.filterAvailable")
              }}
            </button>
          </div>
          <RinInput
            v-model="searchQuery"
            type="search"
            size="sm"
            style="width: min(260px, 100%)"
            :placeholder="t('adminModules.searchPlaceholder')"
            :aria-label="t('adminModules.searchPlaceholder')"
            :clear-label="t('adminModules.clearSearch')"
          />
        </RinRow>
      </RinRow>

      <PluginDeployPanel
        v-if="activeTab === 'deploy'"
        @status-change="handleDeployStatusChange"
        @browse-official="setTab('community')"
      />

      <ExtensionsListPanel
        v-else-if="activeTab === 'community'"
        :entries="unifiedExtensions"
        :filter="extensions.extensionFilter.value"
        :trimmed-search="trimmedSearch"
        :other-tab-match-count="otherTabMatchCount"
        :saving="saving"
        :themes-module-enabled="themesModuleEnabled"
        :highlighted-plugin-id="highlightedPluginId"
        :connected="extensions.isDeployConnected.value"
        :has-pending-deploy="extensions.hasPendingDeploy.value"
        :deploying-quick="extensions.deployingQuick.value"
        :catalog-error="extensions.catalogError.value"
        :catalog-loading="extensions.catalogLoading.value"
        :mutating-repo-key="extensions.mutatingRepoKey.value"
        :get-plugin-label="getPluginLabel"
        :get-plugin-description="getPluginDescription"
        :get-plugin-settings-slot-id="getPluginSettingsSlotId"
        :get-catalog-label="extensions.getCatalogLabel"
        :get-catalog-description="extensions.getCatalogDescription"
        :get-docs-url="extensions.getDocsUrl"
        :find-fallback-theme="findFallbackTheme"
        @toggle="toggleModule"
        @disable="confirmDisableModule"
        @disable-theme="confirmDisableTheme"
        @configure="openConfig"
        @open-settings="openPluginSettings"
        @purge="openPurge"
        @activate-theme="activateTheme"
        @manage-theme="router.push('/themes')"
        @open-url="extensions.openExternalUrl"
        @add-official="extensions.addOfficialPlugin"
        @cancel-pending="extensions.cancelPendingOfficialPlugin"
        @remove-from-deploy="extensions.removeInstalledFromDeploy"
        @copy-spec="extensions.copyRepoSpec"
        @retry-catalog="extensions.loadCatalog(true)"
        @deploy-now="extensions.triggerQuickDeploy"
        @go-to-deploy="setTab('deploy')"
        @clear-search="searchQuery = ''"
        @switch-tab="switchToOtherTab"
        @reset-filter="extensions.extensionFilter.value = 'all'"
      />

      <BuiltinModulesPanel
        v-else
        :plugins="filteredPlugins"
        :trimmed-search="trimmedSearch"
        :other-tab-match-count="otherTabMatchCount"
        :saving="saving"
        :themes-module-enabled="themesModuleEnabled"
        :highlighted-plugin-id="highlightedPluginId"
        :get-plugin-label="getPluginLabel"
        :get-plugin-description="getPluginDescription"
        :get-plugin-settings-slot-id="getPluginSettingsSlotId"
        :find-fallback-theme="findFallbackTheme"
        @toggle="toggleModule"
        @disable="confirmDisableModule"
        @disable-theme="confirmDisableTheme"
        @configure="openConfig"
        @open-settings="openPluginSettings"
        @purge="openPurge"
        @activate-theme="activateTheme"
        @manage-theme="router.push('/themes')"
        @clear-search="searchQuery = ''"
        @switch-tab="switchToOtherTab"
      />
    </template>

    <OrphanPluginsDialog v-model:open="orphansDialogOpen" :orphans="orphans" @purge="openPurge" />

    <PluginConfigDialog
      v-model:open="configDialogOpen"
      :plugin="activeConfigPlugin"
      @saved="refreshAll(true)"
    />

    <PluginPurgeDialog
      v-model:open="purgeDialogOpen"
      :plugin-id="activePurgeId"
      :plugin-name="activePurgeName"
      @purged="refreshAll(true)"
    />
  </RinColumn>
</template>

<style src="./modules-page.less" scoped lang="less" />
