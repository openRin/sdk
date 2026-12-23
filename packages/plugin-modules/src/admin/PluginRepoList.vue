<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinCallout,
  RinCard,
  RinCode,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinEmptyState,
  RinRow,
} from "@openrin/ui";
import { GitBranch, Package, Plus, Puzzle, RefreshCw, Rocket } from "lucide-vue-next";
import { isBuiltinPluginSpec, splitRepoSpec } from "../plugin-deploy/helpers.ts";

const props = defineProps<{
  status: PluginDeployStatusDTO;
  refreshingRepos: boolean;
  deploying: boolean;
  getRepoMenuItems: (spec: string) => RinDropdownMenuItem[];
}>();

const emit = defineEmits<{
  refresh: [];
  addRepo: [];
  deploy: [];
  browseOfficial: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinCard variant="elevated" padding="none">
    <div class="deploy-card-header">
      <div class="deploy-header-left">
        <Package :size="16" class="deploy-muted-icon" />
        <h2 class="rin-text deploy-section-title" data-size="sm" data-weight="semibold">
          {{ t("adminPlugins.reposTitle") }}
        </h2>
        <RinBadge v-if="props.status.plugins.length > 0" variant="counter" tone="muted">
          {{ props.status.plugins.length }}
        </RinBadge>
        <RinBadge v-if="props.status.hasPendingChanges" variant="dot" tone="accent">
          {{ t("adminPlugins.pendingBadge") }}
        </RinBadge>
      </div>

      <div class="deploy-header-actions">
        <RinButton
          size="sm"
          variant="ghost"
          :disabled="props.refreshingRepos"
          @click="emit('refresh')"
        >
          <RefreshCw :size="14" :class="{ 'plugin-spin': props.refreshingRepos }" />
          <span>{{
            props.refreshingRepos ? t("adminPlugins.refreshingRepos") : t("adminPlugins.refreshRepos")
          }}</span>
        </RinButton>
        <RinButton size="sm" variant="secondary" @click="emit('addRepo')">
          <Plus :size="14" />
          <span>{{ t("adminPlugins.addRepo") }}</span>
        </RinButton>
        <RinButton size="sm" variant="primary" :disabled="props.deploying" @click="emit('deploy')">
          <Rocket :size="14" />
          <span>{{ props.deploying ? t("adminPlugins.deploying") : t("adminPlugins.deployNow") }}</span>
        </RinButton>
      </div>
    </div>

    <div
      v-if="props.status.pluginsSyncError || props.status.hasPendingChanges"
      class="deploy-callout-band"
    >
      <RinCallout
        v-if="props.status.pluginsSyncError"
        tone="warning"
        :description="t('adminPlugins.syncErrorHint', { error: props.status.pluginsSyncError })"
      />
      <RinCallout
        v-else-if="props.status.hasPendingChanges"
        tone="info"
        :description="t('adminPlugins.pendingDeployNotice')"
      />
    </div>

    <div v-if="props.status.plugins.length > 0" class="deploy-repo-list">
      <div v-for="spec in props.status.plugins" :key="spec" class="deploy-repo-row">
        <RinRow :gap="3" align="center" justify="between">
          <RinRow :gap="2" align="center" style="min-width: 0;">
            <Puzzle
              v-if="isBuiltinPluginSpec(spec)"
              :size="15"
              class="deploy-row-icon deploy-row-icon--builtin"
            />
            <GitBranch v-else :size="15" class="deploy-row-icon" />
            <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">{{
              splitRepoSpec(spec).repo
            }}</span>
            <RinBadge v-if="isBuiltinPluginSpec(spec)" tone="accent">
              {{ t("adminPlugins.builtinOptInBadge") }}
            </RinBadge>
            <RinCode
              v-else-if="splitRepoSpec(spec).ref"
              :code="splitRepoSpec(spec).ref!"
              variant="chip"
            />
          </RinRow>
          <RinDropdownMenu
            :items="props.getRepoMenuItems(spec)"
            :aria-label="t('common.moreActions')"
          />
        </RinRow>
      </div>
    </div>

    <div v-else class="deploy-empty-wrap">
      <RinEmptyState :icon="Package" :title="t('adminPlugins.emptyRepos')">
        <template #action>
          <RinRow :gap="2" align="center" wrap justify="center">
            <RinButton size="sm" variant="secondary" @click="emit('browseOfficial')">
              <Package :size="14" />
              <span>{{ t("adminModules.browseOfficialPlugins") }}</span>
            </RinButton>
            <RinButton size="sm" variant="secondary" @click="emit('addRepo')">
              <Plus :size="14" />
              <span>{{ t("adminPlugins.addRepo") }}</span>
            </RinButton>
          </RinRow>
        </template>
      </RinEmptyState>
    </div>
  </RinCard>
</template>

<style src="./plugin-deploy.less" scoped lang="less" />
