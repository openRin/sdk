<script setup lang="ts">
import { AdminSkeleton } from "@openrin/admin-ui";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import { RinBadge, RinCard, RinColumn, RinRow } from "@openrin/ui";
import { Github } from "lucide-vue-next";
import AddPluginRepoDialog from "../plugin-deploy/AddPluginRepoDialog.vue";
import DeployTargetDialog from "../plugin-deploy/DeployTargetDialog.vue";
import GitHubAppCreateDialog from "../plugin-deploy/GitHubAppCreateDialog.vue";
import PluginSetupStepper from "../plugin-deploy/PluginSetupStepper.vue";
import GitHubConnectionCard from "./GitHubConnectionCard.vue";
import PluginRepoList from "./PluginRepoList.vue";
import ReleaseChannelSection from "./ReleaseChannelSection.vue";
import { usePluginDeploy } from "./use-plugin-deploy.ts";

const emit = defineEmits<{
  statusChange: [status: PluginDeployStatusDTO];
}>();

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
}

function handleVersionDeployed(next: PluginDeployStatusDTO) {
  status.value = next;
  startPollingIfActive();
}
</script>

<template>
  <div class="deploy-panel">
    <AdminSkeleton v-if="!hasLoaded" variant="form" />

    <RinColumn v-else-if="!status.app || !status.installation" :gap="4">
      <ReleaseChannelSection
        :connected="false"
        @saved="handleVersionSaved"
        @deployed="handleVersionDeployed"
      />

      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="4">
          <RinRow :gap="2" align="center" wrap>
            <Github :size="16" class="deploy-muted-icon" />
            <h2 class="rin-text deploy-section-title" data-size="sm" data-weight="semibold">
              {{ t("adminPlugins.connectionTitle") }}
            </h2>
            <RinBadge :tone="status.app ? 'accent' : 'muted'">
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

    <RinColumn v-else :gap="4">
      <ReleaseChannelSection
        :connected="true"
        @saved="handleVersionSaved"
        @deployed="handleVersionDeployed"
      />

      <PluginRepoList
        :status="status"
        :refreshing-repos="refreshingRepos"
        :deploying="deploying"
        :get-repo-menu-items="getRepoMenuItems"
        @refresh="loadStatus(false, true, true)"
        @add-repo="addRepoDialogOpen = true"
        @deploy="handleDeployNow"
      />

      <GitHubConnectionCard
        :status="status"
        :run-status-meta="runStatusMeta"
        :is-deploy-failed="isDeployFailed"
        :refreshing-run="refreshingRun"
        @refresh-run="refreshRunStatus(false)"
        @change-target="openTargetDialog"
        @reinstall="openInstallUrl"
        @disconnect="confirmDisconnect"
      />
    </RinColumn>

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
