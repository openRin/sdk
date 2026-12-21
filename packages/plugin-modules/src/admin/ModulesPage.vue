<script setup lang="ts">
import { AdminSkeleton } from "@openrin/admin-ui";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDialog,
  RinEmptyState,
  RinInput,
  RinRow,
} from "@openrin/ui";
import { Github, Package, Search, Trash2, X } from "lucide-vue-next";
import { ref, watch } from "vue";
import ModulePluginRow from "./ModulePluginRow.vue";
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
  otherTabMatchCount,
  manageBadgeMeta,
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
          <div class="modules-search-wrap">
            <Search :size="14" class="modules-search-icon" />
            <RinInput
              v-model="searchQuery"
              class="modules-search-input"
              :placeholder="t('adminModules.searchPlaceholder')"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="modules-search-clear"
              :aria-label="t('adminModules.clearSearch')"
              @click="searchQuery = ''"
            >
              <X :size="13" />
            </button>
          </div>
        </RinRow>
      </RinRow>

      <PluginDeployPanel
        v-if="activeTab === 'deploy'"
        @status-change="handleDeployStatusChange"
      />

      <template v-else>
        <RinCard v-if="filteredPlugins.length > 0" variant="elevated" padding="none">
          <div class="plugin-list">
            <ModulePluginRow
              v-for="plugin in filteredPlugins"
              :key="plugin.id"
              :plugin="plugin"
              :label="getPluginLabel(plugin)"
              :description="getPluginDescription(plugin)"
              :saving="saving"
              :settings-slot-id="plugin.enabled ? getPluginSettingsSlotId(plugin.id) : undefined"
              :highlighted="highlightedPluginId === plugin.id"
              :can-disable-theme="
                plugin.kind === 'theme' && plugin.enabled && Boolean(findFallbackTheme(plugin))
              "
              :show-manage-theme="themesModuleEnabled"
              @toggle="toggleModule"
              @disable="confirmDisableModule"
              @disable-theme="confirmDisableTheme"
              @configure="openConfig"
              @open-settings="openPluginSettings"
              @purge="openPurge"
              @activate-theme="activateTheme"
              @manage-theme="router.push('/themes')"
            />
          </div>
        </RinCard>

        <RinCard v-else variant="elevated" padding="md">
          <RinEmptyState
            v-if="trimmedSearch"
            :icon="Search"
            :title="t('adminModules.searchEmptyTitle')"
            :description="t('adminModules.searchEmptyDesc', { query: trimmedSearch })"
          >
            <template #action>
              <RinRow :gap="2" align="center" wrap justify="center">
                <RinButton size="sm" variant="secondary" @click="searchQuery = ''">
                  {{ t("adminModules.clearSearch") }}
                </RinButton>
                <RinButton
                  v-if="otherTabMatchCount > 0"
                  size="sm"
                  variant="primary"
                  @click="switchToOtherTab"
                >
                  {{
                    t("adminModules.searchFoundInOtherTab", {
                      count: otherTabMatchCount,
                      tab:
                        activeTab === "builtin"
                          ? t("adminModules.tabCommunity")
                          : t("adminModules.tabBuiltin"),
                    })
                  }}
                </RinButton>
              </RinRow>
            </template>
          </RinEmptyState>

          <RinEmptyState
            v-else
            :icon="Package"
            :title="t('adminModules.emptyCommunityTitle')"
            :description="t('adminModules.emptyCommunityDesc')"
          >
            <template #action>
              <RinButton size="sm" variant="primary" @click="setTab('deploy')">
                <Github :size="14" />
                <span>{{ t("adminModules.managePluginsBtn") }}</span>
              </RinButton>
            </template>
          </RinEmptyState>
        </RinCard>
      </template>
    </template>

    <RinDialog
      v-model:open="orphansDialogOpen"
      :title="t('adminModules.orphanedTitle')"
      size="md"
    >
      <RinColumn :gap="3">
        <p class="rin-text" data-size="xs" data-tone="muted" style="margin: 0;">
          {{ t("adminModules.orphanedDesc") }}
        </p>
        <div class="orphan-list">
          <RinRow
            v-for="orphan in orphans"
            :key="orphan.pluginId"
            align="center"
            justify="between"
            :gap="3"
            class="orphan-row"
          >
            <RinColumn :gap="1" style="min-width: 0; flex: 1 1 0%;">
              <code class="rin-text" data-size="sm" data-weight="medium">{{ orphan.pluginId }}</code>
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{
                  t("adminModules.orphanedMeta", {
                    tables: orphan.tables.length,
                    kv: orphan.kvCount,
                    migrations: orphan.migrationCount,
                  })
                }}
              </span>
            </RinColumn>
            <RinButton
              variant="danger"
              size="sm"
              @click="openPurge(orphan.pluginId, orphan.pluginId)"
            >
              <Trash2 :size="14" />
              <span>{{ t("adminModules.purgeAction") }}</span>
            </RinButton>
          </RinRow>
        </div>
      </RinColumn>
    </RinDialog>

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
