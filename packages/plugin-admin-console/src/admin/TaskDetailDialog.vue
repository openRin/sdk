<script setup lang="ts">
import type { AdminTranslateFn } from "@openrin/admin-runtime";
import type { BackgroundJobDTO, BackgroundJobStatus } from "@openrin/contracts";
import { RinButton, RinColumn, RinDialog, RinRow } from "@openrin/ui";
import { computed } from "vue";
import { useRouter } from "vue-router";
import {
  canCancelTask,
  canRetryTask,
  extractJobPaths,
  extractJobReason,
  extractJobSummary,
  formatJobDuration,
  formatJobTimestamp,
  translateJobPhase,
  translateTaskError,
} from "./use-tasks-popover.ts";

const MAX_DISPLAY_PATHS = 50;

const props = defineProps<{
  job: BackgroundJobDTO | null;
  t: AdminTranslateFn;
  pluginDisplayName: (pluginId: string) => string;
  statusLabel: (status: BackgroundJobStatus) => string;
  scheduledText?: (runAfter: string | null | undefined) => string;
  dismissible?: boolean;
  dismissed?: boolean;
  pluginRoute?: string | null;
  busy?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  dismiss: [];
  runNow: [];
  cancel: [];
  retry: [];
  navigate: [];
}>();

const router = useRouter();
const paths = computed(() => extractJobPaths(props.job?.meta));
const visiblePaths = computed(() => paths.value.slice(0, MAX_DISPLAY_PATHS));
const hiddenPathsCount = computed(() => Math.max(0, paths.value.length - MAX_DISPLAY_PATHS));
const reason = computed(() => extractJobReason(props.job?.meta, props.t));
const phaseText = computed(() => translateJobPhase(props.job?.phase, props.t));
const summaryText = computed(() => extractJobSummary(props.job?.meta, props.t));
const hasFooterActions = computed(
  () =>
    Boolean(props.pluginRoute) ||
    Boolean(props.dismissible) ||
    Boolean(props.job && canCancelTask(props.job)) ||
    Boolean(props.job && props.job.status === "scheduled") ||
    Boolean(props.job && canRetryTask(props.job, Boolean(props.dismissed))),
);

function handleOpenPlugin() {
  if (!props.pluginRoute) return;
  void router.push(props.pluginRoute);
  emit("navigate");
}
</script>

<template>
  <RinDialog
    :open="Boolean(job)"
    :title="t('adminTasks.detailTitle')"
    :close-label="t('adminTasks.close')"
    top-layer
    @update:open="(val) => { if (!val) emit('close'); }"
  >
    <RinColumn v-if="job" :gap="2">
      <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailType") }}</span>
        <span class="rin-tasks-detail-value">{{ job.type }}</span>
      </RinRow>
      <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailPlugin") }}</span>
        <span class="rin-tasks-detail-value">{{ pluginDisplayName(job.pluginId) }}</span>
      </RinRow>
      <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailStatus") }}</span>
        <span class="rin-tasks-detail-value">{{ statusLabel(job.status) }}</span>
      </RinRow>
      <RinRow v-if="phaseText" align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailPhase") }}</span>
        <span class="rin-tasks-detail-value">{{ phaseText }}</span>
      </RinRow>
      <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailProgress") }}</span>
        <span class="rin-tasks-detail-value">
          {{
            t("adminTasks.progressLabel", {
              done: job.completed + job.skipped + job.failed,
              total: job.total,
            })
          }}
        </span>
      </RinRow>
      <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailDuration") }}</span>
        <span class="rin-tasks-detail-value">{{ formatJobDuration(job) }}</span>
      </RinRow>
      <RinRow v-if="job.createdAt" align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailCreatedAt") }}</span>
        <span class="rin-tasks-detail-value">{{ formatJobTimestamp(job.createdAt, true) }}</span>
      </RinRow>
      <RinRow v-if="job.status === 'scheduled' && job.runAfter" align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailRunAfter") }}</span>
        <span class="rin-tasks-detail-value">
          {{ formatJobTimestamp(job.runAfter, true) }}<template v-if="scheduledText"> · {{ scheduledText(job.runAfter) }}</template>
        </span>
      </RinRow>
      <RinRow v-if="job.startedAt" align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailStartedAt") }}</span>
        <span class="rin-tasks-detail-value">{{ formatJobTimestamp(job.startedAt, true) }}</span>
      </RinRow>
      <RinRow v-if="job.finishedAt" align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailFinishedAt") }}</span>
        <span class="rin-tasks-detail-value">{{ formatJobTimestamp(job.finishedAt, true) }}</span>
      </RinRow>
      <RinRow v-if="reason" align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailReason") }}</span>
        <span class="rin-tasks-detail-value">{{ reason }}</span>
      </RinRow>
      <RinRow v-if="summaryText" align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailSummary") }}</span>
        <span class="rin-tasks-detail-value">{{ summaryText }}</span>
      </RinRow>
      <RinRow v-if="job.cacheScope" align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailCacheScope") }}</span>
        <span class="rin-tasks-detail-value">{{ job.cacheScope }}</span>
      </RinRow>
      <RinColumn v-if="paths.length > 0" :gap="2" class="rin-tasks-detail-section">
        <span class="rin-tasks-detail-label">
          {{ t("adminTasks.detailPaths", { count: paths.length }) }}
        </span>
        <div class="rin-tasks-path-list">
          <div v-for="p in visiblePaths" :key="p" class="rin-tasks-path-item">{{ p }}</div>
          <div v-if="hiddenPathsCount > 0" class="rin-tasks-path-more">
            {{ t("adminTasks.morePaths", { count: hiddenPathsCount }) }}
          </div>
        </div>
      </RinColumn>
      <RinColumn v-if="job.errors.length > 0" :gap="2" class="rin-tasks-detail-section">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailErrors") }}</span>
        <div v-for="(entry, idx) in job.errors" :key="idx" class="rin-tasks-error-entry">
          <strong v-if="entry.item" class="rin-tasks-error-item">{{ entry.item }}</strong>
          <span>{{ translateTaskError(entry.message, t) }}</span>
          <time v-if="entry.at" class="rin-tasks-error-time" :datetime="entry.at">
            {{ formatJobTimestamp(entry.at, true) }}
          </time>
        </div>
      </RinColumn>
      <RinRow v-if="hasFooterActions" align="center" justify="end" :gap="2" wrap class="rin-tasks-detail-footer">
        <RinButton v-if="canCancelTask(job)" type="button" size="sm" variant="danger" :loading="busy" class="rin-tasks-detail-cancel" @click="emit('cancel')">
          {{ t("adminTasks.cancel") }}
        </RinButton>
        <RinButton v-if="pluginRoute" type="button" size="sm" variant="secondary" @click="handleOpenPlugin">
          {{ t("adminTasks.openPlugin") }}
        </RinButton>
        <RinButton v-if="dismissible" type="button" size="sm" variant="secondary" @click="emit('dismiss')">
          {{ t("adminTasks.dismiss") }}
        </RinButton>
        <RinButton v-if="job.status === 'scheduled'" type="button" size="sm" variant="primary" :loading="busy" @click="emit('runNow')">
          {{ t("adminTasks.runNow") }}
        </RinButton>
        <RinButton v-if="canRetryTask(job, Boolean(dismissed))" type="button" size="sm" variant="primary" :loading="busy" @click="emit('retry')">
          {{ t("adminTasks.retry") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less" src="./task-detail-dialog.less"></style>
