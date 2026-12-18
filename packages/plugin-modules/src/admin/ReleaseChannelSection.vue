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
  effectiveTargetVersion,
  effectiveUpdateAvailable,
  effectiveUpToDate,
  effectiveSpec,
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
  <div v-if="!loading && (info || props.connected)" class="release-card">
    <RinColumn :gap="3">
      <RinRow :gap="3" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center" wrap>
          <Tag :size="15" class="release-icon" />
          <h2 class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminPlugins.versionTitle") }}
          </h2>
          <RinBadge v-if="info?.currentVersion" tone="muted">v{{ info.currentVersion }}</RinBadge>
          <RinBadge v-if="effectiveUpdateAvailable && effectiveTargetVersion" tone="accent">
            {{ t("adminPlugins.versionUpdateAvailable", { version: effectiveTargetVersion }) }}
          </RinBadge>
          <RinBadge v-else-if="effectiveUpToDate" tone="success">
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

      <RinColumn :gap="2">
        <RinRow :gap="2" align="start" wrap>
          <div class="release-mode-wrap">
            <RinSegmented
              :model-value="mode"
              :options="modeOptions"
              size="sm"
              :aria-label="t('adminPlugins.versionModeAria')"
              @update:model-value="setMode"
            />
          </div>

          <div class="release-picker-wrap">
            <RinSelect
              v-if="mode === 'channel'"
              :model-value="selectedChannel"
              :options="channelOptions"
              :aria-label="t('adminPlugins.versionChannelLabel')"
              size="sm"
              :disabled="busy"
              @update:model-value="setChannel"
            />
            <RinInput
              v-else
              v-model="pinnedVersion"
              :aria-label="t('adminPlugins.versionPinLabel')"
              :placeholder="t('adminPlugins.versionPinPlaceholder')"
              :error="pinnedError"
              size="sm"
              :disabled="busy"
            />
          </div>

          <RinRow v-if="props.connected" :gap="2" align="center" class="release-actions">
            <RinButton size="sm" variant="secondary" :disabled="!canSave" @click="handleSave">
              <Save :size="14" />
              <span>{{ t("adminPlugins.versionSave") }}</span>
            </RinButton>
            <RinButton size="sm" variant="primary" :disabled="!canDeploy" @click="handleDeploy">
              <Rocket :size="14" />
              <span>{{
                deploying ? t("adminPlugins.deploying") : t("adminPlugins.versionDeploy")
              }}</span>
            </RinButton>
          </RinRow>
        </RinRow>

        <RinColumn :gap="1">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ mode === "channel" ? activeChannelHint : t("adminPlugins.versionPinHint") }}
          </span>
          <span v-if="mode === 'channel'" class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminPlugins.channelDevSourceNote") }}
          </span>
          <span
            v-if="!props.connected"
            class="rin-text release-manual-hint"
            data-size="xs"
            data-tone="muted"
          >
            {{ t("adminPlugins.versionDisconnectedHint", { version: effectiveSpec }) }}
          </span>
        </RinColumn>
      </RinColumn>
    </RinColumn>
  </div>
</template>

<style scoped lang="less">
.release-card {
  padding: 0.75rem 1rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
}

.release-icon {
  color: var(--rin-text-muted);
  flex-shrink: 0;
}

.release-mode-wrap {
  flex-shrink: 0;
}

.release-picker-wrap {
  flex: 1 1 13rem;
  min-width: 12rem;
}

.release-actions {
  flex-shrink: 0;
  min-height: var(--rin-control-h-sm);
}

.release-manual-hint {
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
