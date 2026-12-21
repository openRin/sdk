<script setup lang="ts">
import { taskSummaryState, triggerCacheNoticeAction } from "@openrin/admin-runtime";
import { AdminPagination, PluginSlot } from "@openrin/admin-ui";
import {
  RinBadge,
  RinButton,
  RinColumn,
  RinDialog,
  RinEmptyState,
  RinProgress,
  RinRow,
  RinSegmented,
  RinSelect,
} from "@openrin/ui";
import { RefreshCw, Trash2 } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import {
  formatJobDuration,
  jobDisplayTitle,
  jobProgressPercent,
  statusBadgeTone,
  translateTaskText,
  useTasksPage,
} from "./use-tasks-page.ts";

const {
  t,
  activeTab,
  statusFilter,
  page,
  pageSize,
  total,
  items,
  loading,
  busyJobId,
  selectedJob,
  showCacheTab,
  tabOptions,
  statusOptions,
  pluginDisplayName,
  statusLabel,
  scheduledText,
  refreshAll,
  handlePageChange,
  handleRunNow,
  handleCancel,
  handleRetry,
  handleClearHistory,
} = useTasksPage();

const busyNoticeId = ref<string | null>(null);

async function runNotice(id: string) {
  const notice = taskSummaryState.cacheNotices.find((n) => n.id === id);
  if (!notice) return;
  busyNoticeId.value = id;
  try {
    await triggerCacheNoticeAction(notice);
    await refreshAll();
  } finally {
    busyNoticeId.value = null;
  }
}

onMounted(() => {
  void refreshAll();
});
</script>

<template>
  <RinColumn :gap="4">
    <RinRow align="center" justify="between" :gap="3" wrap class="rin-tasks-toolbar">
      <RinSegmented
        v-if="showCacheTab"
        :model-value="activeTab"
        :options="tabOptions"
        :aria-label="t('admin.tasks')"
        @update:model-value="(v) => (activeTab = v === 'cache' ? 'cache' : 'tasks')"
      />
      <RinRow align="center" :gap="2" wrap>
        <div v-if="activeTab === 'tasks'" class="rin-tasks-filter">
          <RinSelect
            :model-value="statusFilter"
            size="sm"
            :options="statusOptions"
            :aria-label="t('common.status')"
            @update:model-value="(v) => (statusFilter = v as typeof statusFilter)"
          />
        </div>
        <RinButton type="button" variant="secondary" size="sm" :loading="loading" @click="void refreshAll()">
          <RefreshCw :size="14" />
          <span>{{ t("adminTasks.refresh") }}</span>
        </RinButton>
        <RinButton
          v-if="activeTab === 'tasks'"
          type="button"
          variant="ghost"
          size="sm"
          @click="void handleClearHistory()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminTasks.clearHistory") }}</span>
        </RinButton>
      </RinRow>
    </RinRow>

    <template v-if="activeTab === 'tasks'">
      <div v-if="items.length > 0" class="rin-tasks-card">
        <div v-for="job in items" :key="job.id" class="rin-tasks-row">
          <RinRow align="center" justify="between" :gap="3" wrap>
            <RinColumn :gap="1" class="rin-tasks-row__main">
              <RinRow align="center" :gap="2">
                <span class="rin-tasks-row__title">{{ jobDisplayTitle(job, t) }}</span>
                <RinBadge variant="dot" :tone="statusBadgeTone(job.status)">
                  {{ statusLabel(job.status) }}
                </RinBadge>
              </RinRow>
              <RinRow align="center" :gap="3" wrap class="rin-tasks-row__meta">
                <span>{{ pluginDisplayName(job.pluginId) }}</span>
                <span>
                  {{
                    t("adminTasks.progressLabel", {
                      done: job.completed + job.skipped + job.failed,
                      total: job.total,
                    })
                  }}
                </span>
                <span v-if="job.status === 'scheduled' && job.runAfter">
                  {{ scheduledText(job.runAfter) }}
                </span>
                <span v-else>{{ formatJobDuration(job) }}</span>
              </RinRow>
              <RinProgress
                v-if="job.status === 'running' || job.status === 'queued'"
                spinning
                :indeterminate="job.status === 'queued' || job.total <= 1"
                :value="jobProgressPercent(job)"
              />
              <p v-if="job.lastError" class="rin-tasks-row__error">{{ job.lastError }}</p>
            </RinColumn>

            <RinRow align="center" :gap="2" wrap>
              <RinButton
                v-if="job.status === 'scheduled'"
                type="button"
                size="sm"
                variant="primary"
                :loading="busyJobId === job.id"
                @click="void handleRunNow(job.id)"
              >
                {{ t("adminTasks.runNow") }}
              </RinButton>
              <RinButton
                v-if="job.status === 'scheduled' || job.status === 'queued' || job.status === 'running'"
                type="button"
                size="sm"
                variant="secondary"
                :loading="busyJobId === job.id"
                @click="void handleCancel(job.id)"
              >
                {{ t("adminTasks.cancel") }}
              </RinButton>
              <RinButton
                v-if="job.retryable && (job.status === 'failed' || job.status === 'cancelled')"
                type="button"
                size="sm"
                variant="secondary"
                :loading="busyJobId === job.id"
                @click="void handleRetry(job.id)"
              >
                {{ t("adminTasks.retry") }}
              </RinButton>
              <RinButton type="button" size="sm" variant="ghost" @click="selectedJob = job">
                {{ t("adminTasks.viewDetails") }}
              </RinButton>
            </RinRow>
          </RinRow>
        </div>
      </div>

      <RinEmptyState
        v-else-if="!loading"
        :title="t('adminTasks.emptyTitle')"
        :description="t('adminTasks.emptyDesc')"
      />

      <AdminPagination
        :page="page"
        :page-size="pageSize"
        :total="total"
        :loading="loading"
        @change="void handlePageChange($event)"
      />
    </template>

    <template v-else>
      <RinColumn :gap="3">
        <PluginSlot name="tasks:cache-panel" />

        <div v-if="taskSummaryState.cacheNotices.length > 0" class="rin-tasks-card">
          <div v-for="notice in taskSummaryState.cacheNotices" :key="notice.id" class="rin-tasks-row">
            <RinRow align="center" justify="between" :gap="3" wrap>
              <RinColumn :gap="1" class="rin-tasks-row__main">
                <RinRow align="center" :gap="2" wrap>
                  <span class="rin-tasks-row__title">{{ translateTaskText(notice.title, t, notice.params) }}</span>
                  <RinBadge variant="dot" :tone="notice.tone === 'danger' ? 'danger' : notice.tone === 'warning' ? 'warning' : 'accent'">
                    {{ pluginDisplayName(notice.pluginId) }}
                  </RinBadge>
                  <span v-if="notice.runAfter" class="rin-tasks-row__meta">{{ scheduledText(notice.runAfter) }}</span>
                </RinRow>
                <p class="rin-tasks-row__meta" style="margin: 0;">{{ translateTaskText(notice.description, t, notice.params) }}</p>
                <RinProgress
                  v-if="notice.progress"
                  :spinning="!notice.progress.indeterminate"
                  :indeterminate="Boolean(notice.progress.indeterminate || notice.progress.total === 0)"
                  :value="notice.progress.total > 0 ? Math.round((notice.progress.completed / notice.progress.total) * 100) : 0"
                  :tone="notice.tone === 'danger' ? 'danger' : notice.tone === 'warning' ? 'warning' : 'accent'"
                  :label="notice.progress.total > 0 ? t('adminTasks.progressLabel', { done: notice.progress.completed, total: notice.progress.total }) : translateTaskText(notice.progress.phase, t, notice.params)"
                />
              </RinColumn>
              <RinButton v-if="notice.action" type="button" size="sm" variant="primary" :loading="busyNoticeId === notice.id" @click="void runNotice(notice.id)">
                {{ translateTaskText(notice.action.label, t, notice.params) }}
              </RinButton>
            </RinRow>
          </div>
        </div>

        <RinEmptyState
          v-else
          :title="t('adminTasks.cacheEmptyTitle')"
          :description="t('adminTasks.cacheEmptyDesc')"
        />
      </RinColumn>
    </template>

    <RinDialog
      :open="Boolean(selectedJob)"
      :title="t('adminTasks.detailTitle')"
      :close-label="t('adminTasks.close')"
      @update:open="(val) => { if (!val) selectedJob = null; }"
    >
      <RinColumn v-if="selectedJob" :gap="2">
        <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
          <span class="rin-tasks-detail-label">{{ t("adminTasks.detailType") }}</span>
          <span class="rin-tasks-detail-value">{{ selectedJob.type }}</span>
        </RinRow>
        <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
          <span class="rin-tasks-detail-label">{{ t("adminTasks.detailPlugin") }}</span>
          <span class="rin-tasks-detail-value">{{ pluginDisplayName(selectedJob.pluginId) }}</span>
        </RinRow>
        <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
          <span class="rin-tasks-detail-label">{{ t("adminTasks.detailStatus") }}</span>
          <span class="rin-tasks-detail-value">{{ statusLabel(selectedJob.status) }}</span>
        </RinRow>
        <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
          <span class="rin-tasks-detail-label">{{ t("adminTasks.detailProgress") }}</span>
          <span class="rin-tasks-detail-value">
            {{
              t("adminTasks.progressLabel", {
                done: selectedJob.completed + selectedJob.skipped + selectedJob.failed,
                total: selectedJob.total,
              })
            }}
          </span>
        </RinRow>
        <RinRow align="start" :gap="2" class="rin-tasks-detail-row">
          <span class="rin-tasks-detail-label">{{ t("adminTasks.detailDuration") }}</span>
          <span class="rin-tasks-detail-value">{{ formatJobDuration(selectedJob) }}</span>
        </RinRow>
        <RinRow v-if="selectedJob.cacheScope" align="start" :gap="2" class="rin-tasks-detail-row">
          <span class="rin-tasks-detail-label">{{ t("adminTasks.detailCacheScope") }}</span>
          <span class="rin-tasks-detail-value">{{ selectedJob.cacheScope }}</span>
        </RinRow>
        <RinColumn v-if="selectedJob.errors.length > 0" :gap="2" style="padding-top: 0.5rem;">
          <span class="rin-tasks-detail-label">{{ t("adminTasks.detailErrors") }}</span>
          <div v-for="(entry, idx) in selectedJob.errors" :key="idx" class="rin-tasks-error-entry">
            {{ entry.message }}
          </div>
        </RinColumn>
      </RinColumn>
    </RinDialog>
  </RinColumn>
</template>

<style scoped lang="less" src="./tasks-ui.less"></style>
