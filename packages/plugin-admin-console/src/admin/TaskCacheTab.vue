<script setup lang="ts">
import {
  type AdminTranslateFn,
  taskSummaryState,
  triggerCacheNoticeAction,
} from "@openrin/admin-runtime";
import { PluginSlot } from "@openrin/admin-ui";
import { RinBadge, RinButton, RinColumn, RinEmptyState, RinProgress, RinRow } from "@openrin/ui";
import { ref } from "vue";
import { formatJobTimestamp, translateTaskText } from "./tasks-helpers.ts";

const props = defineProps<{
  t: AdminTranslateFn;
  pluginDisplayName: (pluginId: string) => string;
  scheduledText: (runAfter: string | null | undefined) => string;
  refreshAll: () => Promise<void>;
}>();

const busyNoticeId = ref<string | null>(null);

async function runNotice(id: string) {
  const notice = taskSummaryState.cacheNotices.find((n) => n.id === id);
  if (!notice) return;
  busyNoticeId.value = id;
  try {
    await triggerCacheNoticeAction(notice);
    await props.refreshAll();
  } finally {
    busyNoticeId.value = null;
  }
}
</script>

<template>
  <div class="rin-task-pop__scroll rin-task-pop__cache">
    <PluginSlot name="tasks:cache-panel" />
    <div v-if="taskSummaryState.cacheNotices.length > 0" class="rin-task-pop__list">
      <div v-for="notice in taskSummaryState.cacheNotices" :key="notice.id" class="rin-task-pop__row">
        <RinColumn :gap="2" class="rin-task-pop__main">
          <div class="rin-task-pop__title-line">
            <span class="rin-task-pop__title">{{ translateTaskText(notice.title, t, notice.params) }}</span>
            <RinBadge
              variant="dot"
              :tone="notice.tone === 'danger' ? 'danger' : notice.tone === 'warning' ? 'warning' : 'accent'"
              class="rin-task-pop__badge"
            >
              {{ pluginDisplayName(notice.pluginId) }}
            </RinBadge>
          </div>
          <p class="rin-task-pop__note">{{ translateTaskText(notice.description, t, notice.params) }}</p>
          <span v-if="notice.runAfter" class="rin-task-pop__meta" :title="formatJobTimestamp(notice.runAfter, true)">{{ scheduledText(notice.runAfter) }}</span>
          <time
            v-else-if="typeof notice.meta?.updatedAt === 'string' && notice.meta.updatedAt"
            class="rin-task-pop__meta"
            :datetime="notice.meta.updatedAt"
            :title="formatJobTimestamp(notice.meta.updatedAt, true)"
          >
            {{ formatJobTimestamp(notice.meta.updatedAt, false) }}
          </time>
          <RinProgress
            v-if="notice.progress"
            :spinning="!notice.progress.indeterminate"
            :indeterminate="Boolean(notice.progress.indeterminate || notice.progress.total === 0)"
            :value="notice.progress.total > 0 ? Math.round((notice.progress.completed / notice.progress.total) * 100) : 0"
            :tone="notice.tone === 'danger' ? 'danger' : notice.tone === 'warning' ? 'warning' : 'accent'"
            :label="notice.progress.total > 0 ? t('adminTasks.progressLabel', { done: notice.progress.completed, total: notice.progress.total }) : translateTaskText(notice.progress.phase, t, notice.params)"
          />
          <RinRow v-if="notice.action" justify="end">
            <RinButton
              type="button"
              size="sm"
              variant="primary"
              :loading="busyNoticeId === notice.id"
              @click="void runNotice(notice.id)"
            >
              {{ translateTaskText(notice.action.label, t, notice.params) }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </div>
    </div>
    <RinEmptyState
      v-else
      :title="t('adminTasks.cacheEmptyTitle')"
      :description="t('adminTasks.cacheEmptyDesc')"
    />
  </div>
</template>

<style scoped lang="less" src="./tasks-ui.less"></style>
