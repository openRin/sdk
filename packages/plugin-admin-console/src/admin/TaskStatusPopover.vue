<script setup lang="ts">
import { taskNowMs, taskSummaryState, visibleRecentFailures } from "@openrin/admin-runtime";
import { AdminPagination } from "@openrin/admin-ui";
import {
  RinBadge,
  RinButton,
  RinColumn,
  RinEmptyState,
  RinPopover,
  RinProgress,
  RinRow,
  RinSegmented,
  RinSpinner,
} from "@openrin/ui";
import { Activity, RefreshCw, SlidersHorizontal, Trash2 } from "lucide-vue-next";
import { computed } from "vue";
import TaskCacheTab from "./TaskCacheTab.vue";
import TaskDetailDialog from "./TaskDetailDialog.vue";
import TaskRetentionDialog from "./TaskRetentionDialog.vue";
import {
  canRetryTask,
  formatJobCompactTime,
  formatJobDuration,
  formatJobTimestamp,
  hasTaskRowActions,
  isScheduledTaskDue,
  jobDisplayTitle,
  jobPrimaryTimestamp,
  jobProgressPercent,
  statusBadgeTone,
  translateTaskError,
  useTasksPopover,
} from "./use-tasks-popover.ts";

const {
  t,
  popoverOpen,
  activeTab,
  statusFilter,
  page,
  pageSize,
  total,
  items,
  loading,
  busyJobId,
  selectedJob,
  confirmingAction,
  retentionOpen,
  retentionLoading,
  retentionSaving,
  retentionPolicy,
  canManageTasks,
  showCacheTab,
  tabOptions,
  statusOptions,
  pluginDisplayName,
  pluginAdminRoute,
  isDismissibleFailure,
  isDismissedFailure,
  handleDismissFailure,
  openRetentionDialog,
  handleSaveRetention,
  statusLabel,
  scheduledText,
  refreshAll,
  handlePageChange,
  handleRunNow,
  handleCancel,
  handleRetry,
  handleClearHistory,
  openJobDetails,
} = useTasksPopover();

const activeCount = computed(() => taskSummaryState.activeJobs.length);
const attentionCount = computed(
  () => taskSummaryState.cacheNotices.length + visibleRecentFailures.value.length,
);
const hasDangerAttention = computed(
  () =>
    visibleRecentFailures.value.length > 0 ||
    taskSummaryState.cacheNotices.some((n) => n.tone === "danger"),
);
</script>

<template>
  <RinPopover
    v-model:open="popoverOpen"
    align="end"
    :side-offset="8"
    backdrop
    :aria-label="t('admin.tasks')"
    :dismiss-disabled="Boolean(selectedJob) || confirmingAction || retentionOpen"
    content-class="rin-task-pop__content"
  >
    <template #trigger="{ triggerAttrs }">
      <button
        type="button"
        class="rin-task-pop__trigger"
        v-bind="triggerAttrs"
        :class="{
          'is-active': activeCount > 0,
          'is-attention': activeCount === 0 && attentionCount > 0,
          'is-danger': activeCount === 0 && hasDangerAttention,
        }"
        :aria-label="t('admin.tasks')"
        :title="t('admin.tasks')"
      >
        <template v-if="activeCount > 0">
          <RinSpinner size="sm" />
          <span class="rin-task-pop__trigger-label">{{ t("adminTasks.pillActive", { count: activeCount }) }}</span>
          <span class="rin-task-pop__trigger-count">{{ activeCount }}</span>
        </template>
        <template v-else-if="attentionCount > 0">
          <span class="rin-task-pop__dot" :class="{ 'is-danger': hasDangerAttention }" aria-hidden="true" />
          <span class="rin-task-pop__trigger-label">{{ t("adminTasks.pillAttention", { count: attentionCount }) }}</span>
          <span class="rin-task-pop__trigger-count">{{ attentionCount }}</span>
        </template>
        <Activity v-else :size="16" />
      </button>
    </template>

    <div class="rin-task-pop__panel">
      <RinRow align="center" justify="between" :gap="2" class="rin-task-pop__header">
        <strong class="rin-task-pop__heading">{{ t("admin.tasks") }}</strong>
        <RinRow align="center" :gap="1">
          <RinButton type="button" variant="ghost" size="sm" :loading="loading" :aria-label="t('adminTasks.refresh')" :title="t('adminTasks.refresh')" @click="void refreshAll()">
            <RefreshCw :size="14" />
          </RinButton>
          <RinButton v-if="activeTab === 'tasks' && canManageTasks" type="button" variant="ghost" size="sm" :aria-label="t('adminTasks.autoCleanupTitle')" :title="t('adminTasks.autoCleanupTitle')" @click="void openRetentionDialog()">
            <SlidersHorizontal :size="14" />
          </RinButton>
          <RinButton v-if="activeTab === 'tasks'" type="button" variant="ghost" size="sm" :aria-label="t('adminTasks.clearHistory')" :title="t('adminTasks.clearHistory')" @click="void handleClearHistory()">
            <Trash2 :size="14" />
          </RinButton>
        </RinRow>
      </RinRow>

      <div v-if="showCacheTab" class="rin-task-pop__tabs">
        <RinSegmented :model-value="activeTab" :options="tabOptions" :aria-label="t('admin.tasks')" @update:model-value="(v) => (activeTab = v === 'cache' ? 'cache' : 'tasks')" />
      </div>

      <template v-if="activeTab === 'tasks'">
        <div class="rin-task-pop__filters" role="group" :aria-label="t('common.status')">
          <button
            v-for="opt in statusOptions"
            :key="opt.value || 'all'"
            type="button"
            class="rin-task-pop__filter-pill"
            :class="{ 'is-selected': statusFilter === opt.value }"
            @click="statusFilter = opt.value"
          >
            {{ opt.label }}
          </button>
        </div>

        <div class="rin-task-pop__scroll">
          <div v-if="items.length > 0" class="rin-task-pop__list">
            <div v-for="job in items" :key="job.id" class="rin-task-pop__row">
              <RinColumn :gap="1" class="rin-task-pop__main">
                <div class="rin-task-pop__title-line">
                  <span class="rin-task-pop__title">{{ jobDisplayTitle(job, t) }}</span>
                  <RinBadge variant="dot" :tone="statusBadgeTone(job.status)" class="rin-task-pop__badge">
                    {{ statusLabel(job.status) }}
                  </RinBadge>
                </div>
                <div class="rin-task-pop__meta-row">
                  <div class="rin-task-pop__meta">
                    <span>{{ pluginDisplayName(job.pluginId) }}</span>
                    <span v-if="job.status !== 'scheduled'">
                      {{ t("adminTasks.progressLabel", { done: job.completed + job.skipped + job.failed, total: job.total }) }}
                    </span>
                    <span v-if="job.status === 'scheduled' && job.runAfter" :title="formatJobTimestamp(job.runAfter, true)">{{ scheduledText(job.runAfter) }}</span>
                    <span v-else-if="formatJobDuration(job) !== '—'">{{ formatJobDuration(job) }}</span>
                    <time
                      class="rin-task-pop__time"
                      :datetime="jobPrimaryTimestamp(job)"
                      :title="formatJobTimestamp(jobPrimaryTimestamp(job), true)"
                    >
                      {{ formatJobCompactTime(jobPrimaryTimestamp(job), taskNowMs.value) }}
                    </time>
                  </div>
                  <button
                    v-if="!hasTaskRowActions(job, isDismissibleFailure(job.id), isDismissedFailure(job))"
                    type="button"
                    class="rin-task-pop__detail-link"
                    @click="openJobDetails(job)"
                  >
                    {{ t("adminTasks.viewDetails") }}
                  </button>
                </div>
                <RinProgress
                  v-if="job.status === 'running' || job.status === 'queued' || isScheduledTaskDue(job, taskNowMs.value)"
                  spinning
                  :indeterminate="job.status !== 'running' || job.total <= 1"
                  :value="jobProgressPercent(job)"
                />
                <p v-if="job.lastError" :class="job.status === 'cancelled' ? 'rin-task-pop__note' : 'rin-task-pop__error'">
                  {{ translateTaskError(job.lastError, t) }}
                </p>
                <RinRow
                  v-if="hasTaskRowActions(job, isDismissibleFailure(job.id), isDismissedFailure(job))"
                  align="center"
                  justify="end"
                  :gap="1"
                  class="rin-task-pop__actions"
                >
                  <RinButton v-if="job.status === 'scheduled'" type="button" size="sm" variant="primary" :loading="busyJobId === job.id" @click="void handleRunNow(job.id)">
                    {{ t("adminTasks.runNow") }}
                  </RinButton>
                  <RinButton v-if="canRetryTask(job, isDismissedFailure(job))" type="button" size="sm" variant="secondary" :loading="busyJobId === job.id" @click="void handleRetry(job.id)">
                    {{ t("adminTasks.retry") }}
                  </RinButton>
                  <RinButton v-if="isDismissibleFailure(job.id)" type="button" size="sm" variant="secondary" @click="handleDismissFailure(job.id)">
                    {{ t("adminTasks.dismiss") }}
                  </RinButton>
                  <RinButton type="button" size="sm" variant="ghost" @click="openJobDetails(job)">
                    {{ t("adminTasks.viewDetails") }}
                  </RinButton>
                </RinRow>
              </RinColumn>
            </div>
          </div>
          <div v-else-if="!loading" class="rin-task-pop__empty">
            <RinEmptyState :title="t('adminTasks.emptyTitle')" :description="t('adminTasks.emptyDesc')" />
          </div>
        </div>

        <div v-if="total > pageSize" class="rin-task-pop__pagination">
          <AdminPagination :page="page" :page-size="pageSize" :total="total" :loading="loading" @change="void handlePageChange($event)" />
        </div>
      </template>

      <TaskCacheTab v-else :t="t" :plugin-display-name="pluginDisplayName" :scheduled-text="scheduledText" :refresh-all="refreshAll" />
    </div>
  </RinPopover>

  <TaskDetailDialog
    :job="selectedJob"
    :t="t"
    :plugin-display-name="pluginDisplayName"
    :status-label="statusLabel"
    :scheduled-text="scheduledText"
    :dismissible="Boolean(selectedJob && isDismissibleFailure(selectedJob.id))"
    :dismissed="Boolean(selectedJob && isDismissedFailure(selectedJob))"
    :plugin-route="selectedJob ? pluginAdminRoute(selectedJob.pluginId) : null"
    :busy="Boolean(selectedJob && busyJobId === selectedJob.id)"
    @close="selectedJob = null"
    @dismiss="selectedJob && handleDismissFailure(selectedJob.id)"
    @run-now="selectedJob && void handleRunNow(selectedJob.id)"
    @cancel="selectedJob && void handleCancel(selectedJob)"
    @retry="selectedJob && void handleRetry(selectedJob.id)"
    @navigate="selectedJob = null; popoverOpen = false"
  />

  <TaskRetentionDialog
    v-model:open="retentionOpen"
    :policy="retentionPolicy"
    :t="t"
    :loading="retentionLoading"
    :saving="retentionSaving"
    @save="void handleSaveRetention($event)"
  />
</template>

<style scoped lang="less" src="./tasks-ui.less"></style>
