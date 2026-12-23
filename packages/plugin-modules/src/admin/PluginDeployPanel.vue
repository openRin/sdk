<script setup lang="ts">
import { AdminSkeleton } from "@openrin/admin-ui";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import { RinBadge, RinButton, RinCard, RinColumn, RinDialog, RinRow } from "@openrin/ui";
import { Github, Tag } from "lucide-vue-next";
import { ref } from "vue";
import AddPluginRepoDialog from "../plugin-deploy/AddPluginRepoDialog.vue";
import DeployTargetDialog from "../plugin-deploy/DeployTargetDialog.vue";
import GitHubAppCreateDialog from "../plugin-deploy/GitHubAppCreateDialog.vue";
import PluginSetupStepper from "../plugin-deploy/PluginSetupStepper.vue";
import { pluginDeployApi } from "./deploy-api.ts";
import GitHubConnectionCard from "./GitHubConnectionCard.vue";
import PluginRepoList from "./PluginRepoList.vue";
import ReleaseChannelSection from "./ReleaseChannelSection.vue";
import { usePluginDeploy } from "./use-plugin-deploy.ts";

const emit = defineEmits<{
  statusChange: [status: PluginDeployStatusDTO];
  browseOfficial: [];
}>();

const versionDialogOpen = ref(false);
const connectionDialogOpen = ref(false);
const currentVersion = ref(pluginDeployApi.peekReleaseChannels()?.currentVersion ?? "");

const {
  t,
  hasLoaded,
  status,
  creatingApp,
  syncingInstall,
  deploying,
  refreshingRun,
  refreshingRepos,
  customDialogOpen,
  targetDialogOpen,
  addRepoDialogOpen,
  loadStatus,
  handleCreateApp,
  openInstallUrl,
  handleSyncInstallation,
  openTargetDialog,
  confirmDisconnect,
  getRepoMenuItems,
  handleDeployNow,
  refreshRunStatus,
  runStatusMeta,
  isDeployFailed,
  startPollingIfActive,
} = usePluginDeploy({
  statusChange: (next) => emit("statusChange", next),
});

function handleVersionSaved(next: PluginDeployStatusDTO) {
  status.value = next;
  currentVersion.value =
    pluginDeployApi.peekReleaseChannels()?.currentVersion ?? currentVersion.value;
}

function handleVersionDeployed(next: PluginDeployStatusDTO) {
  status.value = next;
  currentVersion.value =
    pluginDeployApi.peekReleaseChannels()?.currentVersion ?? currentVersion.value;
  versionDialogOpen.value = false;
  startPollingIfActive();
}
</script>

<template>
  <div class="deploy-panel">
    <AdminSkeleton v-if="!hasLoaded" variant="form" />

    <RinColumn v-else-if="!status.app || !status.installation" :gap="3">
      <RinRow :gap="2" align="center" justify="end" wrap>
        <RinButton type="button" variant="secondary" size="sm" @click="versionDialogOpen = true">
          <Tag :size="14" />
          <span>{{ t("adminPlugins.versionTitle") }}</span>
          <span v-if="currentVersion" class="rin-text" data-size="xs" data-tone="muted" style="font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;">
            v{{ currentVersion }}
          </span>
        </RinButton>
      </RinRow>

      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="4">
          <RinRow :gap="2" align="center" wrap>
            <Github :size="16" class="deploy-muted-icon" />
            <h2 class="rin-text deploy-section-title" data-size="sm" data-weight="semibold">
              {{ t("adminPlugins.connectionTitle") }}
            </h2>
            <RinBadge variant="dot" :tone="status.app ? 'accent' : 'muted'">
              {{
                status.app
                  ? t("adminModules.appNeedsInstallBadge")
                  : t("adminModules.appUnconfiguredBadge")
              }}
            </RinBadge>
          </RinRow>

          <PluginSetupStepper
            :status="status"
            :creating-app="creatingApp"
            :syncing-install="syncingInstall"
            @create-one-click="handleCreateApp()"
            @open-custom-create="customDialogOpen = true"
            @install="openInstallUrl"
            @sync-install="handleSyncInstallation"
            @disconnect="confirmDisconnect"
          />
        </RinColumn>
      </RinCard>
    </RinColumn>

    <RinColumn v-else :gap="3">
      <RinRow :gap="2" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center" wrap>
          <RinButton type="button" variant="secondary" size="sm" @click="versionDialogOpen = true">
            <Tag :size="14" />
            <span>{{ t("adminPlugins.versionTitle") }}</span>
            <RinBadge v-if="currentVersion" tone="muted">v{{ currentVersion }}</RinBadge>
          </RinButton>
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            @click="connectionDialogOpen = true"
          >
            <Github :size="14" />
            <span>{{ t("adminPlugins.connectionSettings") }}</span>
            <RinBadge v-if="status.lastDeploy && runStatusMeta" variant="dot" :tone="runStatusMeta.tone">
              {{ runStatusMeta.label }}
            </RinBadge>
            <RinBadge v-else variant="dot" tone="success">
              {{ t("adminPlugins.stepInstalled") }}
            </RinBadge>
          </RinButton>
        </RinRow>
      </RinRow>

      <PluginRepoList
        :status="status"
        :refreshing-repos="refreshingRepos"
        :deploying="deploying"
        :get-repo-menu-items="getRepoMenuItems"
        @refresh="loadStatus(false, true, true)"
        @add-repo="addRepoDialogOpen = true"
        @deploy="handleDeployNow"
        @browse-official="emit('browseOfficial')"
      />
    </RinColumn>

    <RinDialog v-model:open="versionDialogOpen" :title="t('adminPlugins.versionTitle')" size="lg">
      <ReleaseChannelSection
        embedded
        :connected="Boolean(status.app && status.installation)"
        @saved="handleVersionSaved"
        @deployed="handleVersionDeployed"
      />
    </RinDialog>

    <RinDialog
      v-model:open="connectionDialogOpen"
      :title="t('adminPlugins.connectionSettings')"
      size="lg"
    >
      <GitHubConnectionCard
        embedded
        :status="status"
        :run-status-meta="runStatusMeta"
        :is-deploy-failed="isDeployFailed"
        :refreshing-run="refreshingRun"
        @refresh-run="refreshRunStatus(false)"
        @change-target="openTargetDialog"
        @reinstall="openInstallUrl"
        @disconnect="confirmDisconnect"
      />
    </RinDialog>

    <GitHubAppCreateDialog
      v-model:open="customDialogOpen"
      :creating="creatingApp"
      @submit="handleCreateApp"
    />

    <DeployTargetDialog
      v-model:open="targetDialogOpen"
      :status="status"
      @update:status="status = $event"
    />

    <AddPluginRepoDialog
      v-model:open="addRepoDialogOpen"
      :existing-plugins="status.plugins"
      @saved="status = $event"
    />
  </div>
</template>

<style src="./plugin-deploy.less" scoped lang="less" />
