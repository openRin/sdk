<script setup lang="ts">
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinColumn,
  RinInput,
  RinRow,
  RinSegmented,
  RinSelect,
} from "@openrin/ui";
import { RefreshCw, Rocket, Save, Tag } from "lucide-vue-next";
import { toRef } from "vue";
import { useReleaseChannel } from "./use-release-channel.ts";

const props = defineProps<{
  connected: boolean;
}>();

const emit = defineEmits<{
  saved: [status: PluginDeployStatusDTO];
  deployed: [status: PluginDeployStatusDTO];
}>();

const {
  t,
  info,
  loading,
  refreshing,
  busy,
  deploying,
  mode,
  selectedChannel,
  pinnedVersion,
  pinnedError,
  modeOptions,
  channelOptions,
  activeChannelHint,
  canSave,
  canDeploy,
  setMode,
  setChannel,
  load,
  handleSave,
  handleDeploy,
} = useReleaseChannel({
  connected: toRef(props, "connected"),
  onSaved: (status) => emit("saved", status),
  onDeployed: (status) => emit("deployed", status),
});
</script>

<template>
  <div v-if="!loading && info && !props.connected" class="release-readonly-pill">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <Tag :size="14" class="release-icon" />
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminPlugins.versionCurrentLabel") }}
        </span>
        <RinBadge v-if="info.currentVersion" tone="muted">v{{ info.currentVersion }}</RinBadge>
        <RinBadge v-if="info.updateAvailable && info.targetVersion" tone="accent">
          {{ t("adminPlugins.versionUpdateAvailable", { version: info.targetVersion }) }}
        </RinBadge>
        <RinBadge v-else-if="info.currentVersion && !info.fetchError" tone="success">
          {{ t("adminPlugins.versionUpToDate") }}
        </RinBadge>
      </RinRow>
      <RinButton size="sm" variant="ghost" :disabled="refreshing" @click="load(true)">
        <RefreshCw :size="14" :class="{ 'release-spin': refreshing }" />
        <span>{{
          refreshing ? t("adminPlugins.versionChecking") : t("adminPlugins.versionCheckUpdates")
        }}</span>
      </RinButton>
    </RinRow>
  </div>

  <div v-else-if="!loading && props.connected" class="release-card">
    <RinColumn :gap="3">
      <RinRow :gap="3" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center" wrap>
          <Tag :size="16" class="release-icon" />
          <h2 class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminPlugins.versionTitle") }}
          </h2>
          <RinBadge v-if="info?.currentVersion" tone="muted">v{{ info.currentVersion }}</RinBadge>
          <RinBadge v-if="info?.updateAvailable && info.targetVersion" tone="accent">
            {{ t("adminPlugins.versionUpdateAvailable", { version: info.targetVersion }) }}
          </RinBadge>
          <RinBadge v-else-if="info?.currentVersion && !info.fetchError" tone="success">
            {{ t("adminPlugins.versionUpToDate") }}
          </RinBadge>
        </RinRow>

        <RinButton size="sm" variant="ghost" :disabled="refreshing" @click="load(true)">
          <RefreshCw :size="14" :class="{ 'release-spin': refreshing }" />
          <span>{{
            refreshing ? t("adminPlugins.versionChecking") : t("adminPlugins.versionCheckUpdates")
          }}</span>
        </RinButton>
      </RinRow>

      <span v-if="info?.fetchError" class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminPlugins.versionFetchError", { error: info.fetchError }) }}
      </span>

      <RinColumn :gap="3">
        <div class="release-mode-row">
          <RinSegmented
            :model-value="mode"
            :options="modeOptions"
            size="sm"
            :aria-label="t('adminPlugins.versionModeAria')"
            @update:model-value="setMode"
          />
        </div>

        <RinColumn v-if="mode === 'channel'" :gap="1">
          <RinSelect
            :model-value="selectedChannel"
            :options="channelOptions"
            :label="t('adminPlugins.versionChannelLabel')"
            size="sm"
            :disabled="busy"
            @update:model-value="setChannel"
          />
          <span class="rin-text" data-size="xs" data-tone="muted">{{ activeChannelHint }}</span>
          <span class="rin-text release-source-note" data-size="xs" data-tone="muted">
            {{ t("adminPlugins.channelDevSourceNote") }}
          </span>
        </RinColumn>

        <RinColumn v-else :gap="1">
          <RinInput
            v-model="pinnedVersion"
            :label="t('adminPlugins.versionPinLabel')"
            :placeholder="t('adminPlugins.versionPinPlaceholder')"
            :error="pinnedError"
            size="sm"
            :disabled="busy"
          />
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminPlugins.versionPinHint") }}
          </span>
        </RinColumn>
      </RinColumn>

      <RinRow :gap="2" align="center" justify="end" wrap class="release-actions">
        <RinButton size="sm" variant="secondary" :disabled="!canSave" @click="handleSave">
          <Save :size="14" />
          <span>{{ t("adminPlugins.versionSave") }}</span>
        </RinButton>
        <RinButton size="sm" variant="primary" :disabled="!canDeploy" @click="handleDeploy">
          <Rocket :size="14" />
          <span>{{ deploying ? t("adminPlugins.deploying") : t("adminPlugins.versionDeploy") }}</span>
        </RinButton>
      </RinRow>
    </RinColumn>
  </div>
</template>

<style scoped lang="less">
.release-readonly-pill {
  padding: 0.5rem 0.875rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: color-mix(in srgb, var(--rin-surface-muted) 18%, var(--rin-surface));
}

.release-card {
  padding: 0.875rem 1rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
}

.release-icon {
  color: var(--rin-text-muted);
  flex-shrink: 0;
}

.release-mode-row {
  align-self: flex-start;
}

.release-actions {
  padding-top: 0.25rem;
}

.release-source-note {
  margin-top: 0.125rem;
}

@keyframes release-spin {
  to {
    transform: rotate(360deg);
  }
}

.release-spin {
  animation: release-spin 0.8s linear infinite;
}
</style>
