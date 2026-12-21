<script setup lang="ts">
import type { AdminTranslateFn } from "@openrin/admin-runtime";
import type { BackgroundJobDTO, BackgroundJobStatus } from "@openrin/contracts";
import { RinColumn, RinDialog, RinRow } from "@openrin/ui";
import { formatJobDuration, translateTaskError } from "./use-tasks-popover.ts";

defineProps<{
  job: BackgroundJobDTO | null;
  t: AdminTranslateFn;
  pluginDisplayName: (pluginId: string) => string;
  statusLabel: (status: BackgroundJobStatus) => string;
}>();

const emit = defineEmits<{
  close: [];
}>();
</script>

<template>
  <RinDialog
    :open="Boolean(job)"
    :title="t('adminTasks.detailTitle')"
    :close-label="t('adminTasks.close')"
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
      <RinRow v-if="job.cacheScope" align="start" :gap="2" class="rin-tasks-detail-row">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailCacheScope") }}</span>
        <span class="rin-tasks-detail-value">{{ job.cacheScope }}</span>
      </RinRow>
      <RinColumn v-if="job.errors.length > 0" :gap="2" class="rin-tasks-detail-errors">
        <span class="rin-tasks-detail-label">{{ t("adminTasks.detailErrors") }}</span>
        <div v-for="(entry, idx) in job.errors" :key="idx" class="rin-tasks-error-entry">
          {{ translateTaskError(entry.message, t) }}
        </div>
      </RinColumn>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less" src="./tasks-ui.less"></style>
