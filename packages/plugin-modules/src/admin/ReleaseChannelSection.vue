<script setup lang="ts">
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinCallout,
  RinCard,
  RinColumn,
  RinInput,
  RinRow,
  RinSegmented,
  RinSelect,
} from "@openrin/ui";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Rocket,
  Save,
  Tag,
} from "lucide-vue-next";
import { ref, toRef } from "vue";
import DevChannelWarningDialog from "../plugin-deploy/DevChannelWarningDialog.vue";
import { useReleaseChannel } from "./use-release-channel.ts";

const props = withDefaults(
  defineProps<{
    connected: boolean;
    embedded?: boolean;
  }>(),
  { embedded: false },
);

const emit = defineEmits<{
  saved: [status: PluginDeployStatusDTO];
  deployed: [status: PluginDeployStatusDTO];
}>();

const expanded = ref(props.embedded);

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
  activeChannelBadge,
  effectiveTargetVersion,
  effectiveUpdateAvailable,
  effectiveUpToDate,
  isDevChannel,
  effectiveSpec,
  devWarningOpen,
  canSave,
  canDeploy,
  setMode,
  setChannel,
  confirmDevChannel,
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
  <component
    :is="props.embedded ? 'div' : RinCard"
    v-if="!loading && (info || props.connected)"
    v-bind="props.embedded ? {} : { variant: 'elevated', padding: 'md' }"
  >
    <RinColumn :gap="3">
      <div class="release-header">
        <div class="release-header-left">
          <Tag v-if="!props.embedded" :size="16" class="release-icon" />
          <h2 v-if="!props.embedded" class="rin-text release-title" data-size="sm" data-weight="semibold">
            {{ t("adminPlugins.versionTitle") }}
          </h2>
          <span v-if="info?.currentVersion" class="release-version-text">
            v{{ info.currentVersion }}
          </span>
          <RinBadge v-if="isDevChannel" tone="warning">{{ activeChannelBadge }}</RinBadge>
          <span v-else class="rin-text" data-size="xs" data-tone="muted">
            {{ activeChannelBadge }}
          </span>
          <RinBadge
            v-if="!isDevChannel && effectiveUpdateAvailable && effectiveTargetVersion"
            tone="accent"
          >
            {{ t("adminPlugins.versionUpdateAvailable", { version: effectiveTargetVersion }) }}
          </RinBadge>
          <RinBadge v-else-if="!isDevChannel && effectiveUpToDate" variant="dot" tone="success">
            {{ t("adminPlugins.versionUpToDate") }}
          </RinBadge>
        </div>

        <div class="release-header-actions">
          <RinButton size="sm" variant="ghost" :disabled="refreshing" @click="load(true)">
            <RefreshCw :size="14" :class="{ 'release-spin': refreshing }" />
            <span>{{
              refreshing ? t("adminPlugins.versionChecking") : t("adminPlugins.versionCheckUpdates")
            }}</span>
          </RinButton>
          <RinButton
            v-if="!props.embedded"
            size="sm"
            variant="secondary"
            :aria-expanded="expanded"
            @click="expanded = !expanded"
          >
            <span>{{
              expanded ? t("adminPlugins.collapse") : t("adminPlugins.versionConfigure")
            }}</span>
            <ChevronUp v-if="expanded" :size="14" />
            <ChevronDown v-else :size="14" />
          </RinButton>
        </div>
      </div>

      <span v-if="info?.fetchError" class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminPlugins.versionFetchError", { error: info.fetchError }) }}
      </span>

      <div v-if="props.embedded || expanded" class="release-body">
        <RinColumn :gap="3">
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

          <RinColumn :gap="2">
            <RinCallout v-if="isDevChannel" tone="warning" compact>
              <div class="release-dev-callout">
                <AlertTriangle :size="15" class="release-dev-callout-icon" />
                <span class="rin-text release-dev-callout-text" data-size="xs">
                  {{ activeChannelHint }}
                </span>
              </div>
            </RinCallout>
            <span v-else class="rin-text" data-size="xs" data-tone="muted">
              {{ mode === "channel" ? activeChannelHint : t("adminPlugins.versionPinHint") }}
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
      </div>
    </RinColumn>
  </component>

  <DevChannelWarningDialog v-model:open="devWarningOpen" @confirm="confirmDevChannel" />
</template>

<style scoped lang="less">
.release-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.release-header-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  min-width: 0;
  flex: 1 1 auto;
}

.release-title {
  margin: 0;
  white-space: nowrap;
}

.release-version-text {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.75rem;
  color: var(--rin-text-muted);
}

.release-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  flex-shrink: 0;
  white-space: nowrap;
}

.release-body {
  padding-top: 0.875rem;
  border-top: 1px solid var(--rin-border);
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

.release-dev-callout {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
}

.release-dev-callout-icon {
  color: var(--rin-warning);
  flex-shrink: 0;
  margin-top: 2px;
}

.release-dev-callout-text {
  line-height: 1.5;
}

@media (max-width: 640px) {
  .release-header {
    flex-direction: column;
    align-items: stretch;
  }

  .release-header-actions {
    justify-content: flex-end;
  }
}

@keyframes release-spin {
  to {
    transform: rotate(360deg);
  }
}

.release-spin {
  animation: release-spin 0.8s linear infinite;
}

@media (prefers-reduced-motion: reduce) {
  .release-spin {
    animation: none;
  }
}
</style>
