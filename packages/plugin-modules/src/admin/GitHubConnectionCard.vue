<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import { RinBadge, RinButton, RinCard, RinColumn, RinRow } from "@openrin/ui";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Github,
  RefreshCw,
  Settings2,
  Unplug,
} from "lucide-vue-next";
import { ref } from "vue";

interface RunStatusMeta {
  label: string;
  tone: "success" | "danger" | "accent" | "warning";
}

const props = withDefaults(
  defineProps<{
    status: PluginDeployStatusDTO;
    runStatusMeta: RunStatusMeta | null;
    isDeployFailed: boolean;
    refreshingRun: boolean;
    embedded?: boolean;
  }>(),
  { embedded: false },
);

const emit = defineEmits<{
  refreshRun: [];
  changeTarget: [];
  reinstall: [];
  disconnect: [];
}>();

const { t } = useAdminI18n();
const expanded = ref(props.embedded);
</script>

<template>
  <component
    :is="props.embedded ? 'div' : RinCard"
    v-if="props.status.app && props.status.installation"
    v-bind="props.embedded ? {} : { variant: 'elevated', padding: 'md' }"
    :class="{ 'deploy-conn-card--failed': !props.embedded && props.isDeployFailed }"
  >
    <RinColumn :gap="3">
      <div class="deploy-conn-header">
        <div class="deploy-header-left">
          <Github :size="16" class="deploy-muted-icon" />
          <h2 class="rin-text deploy-section-title" data-size="sm" data-weight="semibold">
            {{ props.status.app.name }}
          </h2>
          <RinBadge variant="dot" tone="success">{{ t("adminPlugins.stepInstalled") }}</RinBadge>
          <span
            class="deploy-meta-pill"
            :title="`${props.status.installation.repoFullName} · ${props.status.installation.defaultBranch}`"
          >
            {{ props.status.installation.repoFullName }} · {{ props.status.installation.defaultBranch }}
          </span>
          <RinBadge
            v-if="props.status.lastDeploy && props.runStatusMeta"
            variant="dot"
            :tone="props.runStatusMeta.tone"
          >
            {{ props.runStatusMeta.label }}
          </RinBadge>
        </div>

        <div class="deploy-header-actions">
          <RinButton
            v-if="props.status.lastDeploy"
            size="sm"
            variant="ghost"
            :disabled="props.refreshingRun"
            @click="emit('refreshRun')"
          >
            <RefreshCw :size="14" :class="{ 'plugin-spin': props.refreshingRun }" />
            <span>{{ t("adminPlugins.refreshRun") }}</span>
          </RinButton>
          <RinButton
            v-if="props.status.lastDeploy?.htmlUrl"
            as="a"
            size="sm"
            :variant="props.isDeployFailed ? 'danger' : 'ghost'"
            :href="props.status.lastDeploy.htmlUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink :size="14" />
            <span>{{ t("adminPlugins.viewRun") }}</span>
          </RinButton>
          <RinButton
            v-if="!props.embedded"
            size="sm"
            variant="secondary"
            :aria-expanded="expanded"
            @click="expanded = !expanded"
          >
            <span>{{
              expanded ? t("adminPlugins.collapse") : t("adminPlugins.connectionSettings")
            }}</span>
            <ChevronUp v-if="expanded" :size="14" />
            <ChevronDown v-else :size="14" />
          </RinButton>
        </div>
      </div>

      <div v-if="props.embedded || expanded" class="deploy-conn-details">
        <RinColumn :gap="3">
          <div class="deploy-meta-grid">
            <div class="deploy-meta-item">
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{ t("adminPlugins.targetRepoLabel") }}
              </span>
              <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">
                {{ props.status.installation.repoFullName }}
              </span>
            </div>
            <div class="deploy-meta-item">
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{ t("adminPlugins.targetBranchLabel") }}
              </span>
              <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">
                {{ props.status.installation.defaultBranch }}
              </span>
            </div>
            <div class="deploy-meta-item">
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{ t("adminPlugins.targetWorkflowLabel") }}
              </span>
              <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">
                {{ props.status.installation.workflowFile }}
              </span>
            </div>
          </div>

          <p class="rin-text deploy-conn-hint" data-size="xs" data-tone="muted">
            {{ t("adminPlugins.connectionVarsHint") }}
          </p>

          <RinRow :gap="2" align="center" justify="between" wrap>
            <RinRow :gap="2" align="center" wrap>
              <RinButton size="sm" variant="secondary" @click="emit('changeTarget')">
                <Settings2 :size="14" />
                <span>{{ t("adminPlugins.changeTarget") }}</span>
              </RinButton>
              <RinButton size="sm" variant="secondary" @click="emit('reinstall')">
                <ExternalLink :size="14" />
                <span>{{ t("adminPlugins.installOneClick") }}</span>
              </RinButton>
            </RinRow>

            <RinButton size="sm" variant="danger" @click="emit('disconnect')">
              <Unplug :size="14" />
              <span>{{ t("adminPlugins.disconnect") }}</span>
            </RinButton>
          </RinRow>
        </RinColumn>
      </div>
    </RinColumn>
  </component>
</template>

<style src="./plugin-deploy.less" scoped lang="less" />
