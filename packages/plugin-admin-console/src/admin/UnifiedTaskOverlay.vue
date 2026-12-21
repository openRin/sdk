<script setup lang="ts">
import {
  dismissTaskFailure,
  formatRemainingSeconds,
  hasOverlayContent,
  isModuleEnabled,
  retryTask,
  runTaskNow,
  sessionState,
  taskNowMs,
  taskSummaryState,
  triggerCacheNoticeAction,
  useAdminI18n,
  visibleRecentFailures,
} from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinProgress, RinRow, RinSpinner } from "@openrin/ui";
import { ChevronDown, ChevronUp, X } from "lucide-vue-next";
import { computed, reactive } from "vue";
import { useRoute, useRouter } from "vue-router";
import { jobDisplayTitle, jobProgressPercent, translateTaskText } from "./use-tasks-page.ts";

const route = useRoute();
const router = useRouter();
const { t } = useAdminI18n();
const busyIds = reactive<Record<string, boolean>>({});

const isAuthRoute = computed(
  () =>
    route.path === "/login" ||
    route.path === "/setup" ||
    route.path.startsWith("/login/") ||
    route.path.startsWith("/setup/"),
);
const hasDemoMode = computed(() => isModuleEnabled("demo-mode"));
const isVisible = computed(
  () =>
    Boolean(sessionState.user) &&
    !isAuthRoute.value &&
    route.path !== "/tasks" &&
    hasOverlayContent.value,
);

const activeCount = computed(() => taskSummaryState.activeJobs.length);
const attentionCount = computed(
  () => taskSummaryState.cacheNotices.length + visibleRecentFailures.value.length,
);
const visibleNotices = computed(() => taskSummaryState.cacheNotices.slice(0, 2));
const visibleJobs = computed(() => taskSummaryState.activeJobs.slice(0, 2));
const visibleFailures = computed(() => visibleRecentFailures.value.slice(0, 1));
const extraCount = computed(() => {
  const total =
    taskSummaryState.cacheNotices.length +
    taskSummaryState.activeJobs.length +
    visibleRecentFailures.value.length;
  const shown =
    visibleNotices.value.length + visibleJobs.value.length + visibleFailures.value.length;
  return Math.max(0, total - shown);
});

function formatCountdown(runAfter: string | null | undefined): string {
  const secs = formatRemainingSeconds(runAfter, taskNowMs.value);
  return secs > 0 ? t("adminTasks.scheduledIn", { seconds: secs }) : t("adminTasks.scheduledSoon");
}

async function onRunNoticeAction(noticeId: string) {
  const notice = taskSummaryState.cacheNotices.find((n) => n.id === noticeId);
  if (!notice) return;
  busyIds[notice.id] = true;
  try {
    await triggerCacheNoticeAction(notice);
  } finally {
    delete busyIds[notice.id];
  }
}

async function onRunJobNow(jobId: string) {
  busyIds[jobId] = true;
  try {
    await runTaskNow(jobId);
  } finally {
    delete busyIds[jobId];
  }
}

async function onRetryJob(jobId: string) {
  busyIds[jobId] = true;
  try {
    await retryTask(jobId);
  } finally {
    delete busyIds[jobId];
  }
}
</script>

<template>
  <Transition name="rin-task-float">
    <aside
      v-if="isVisible"
      class="rin-task-float"
      :class="{
        'is-minimized': taskSummaryState.minimized,
        'has-demo-pill': hasDemoMode,
      }"
      role="status"
      aria-live="polite"
    >
      <button
        v-if="taskSummaryState.minimized"
        type="button"
        class="rin-task-float__pill-btn"
        :aria-label="t('adminTasks.expand')"
        @click="taskSummaryState.minimized = false"
      >
        <RinSpinner v-if="activeCount > 0" size="sm" />
        <span v-else class="rin-task-float__pill-dot" aria-hidden="true" />
        <span class="rin-task-float__pill-label">
          {{
            activeCount > 0
              ? t("adminTasks.pillActive", { count: activeCount })
              : t("adminTasks.pillAttention", { count: attentionCount })
          }}
        </span>
        <ChevronUp :size="14" class="rin-task-float__pill-chevron" />
      </button>

      <RinColumn v-else :gap="2">
        <RinRow align="center" justify="between" :gap="2">
          <strong class="rin-task-float__title rin-task-float__heading">
            {{ t("adminTasks.overlayTitle") }}
          </strong>
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            :aria-label="t('adminTasks.minimize')"
            :title="t('adminTasks.minimize')"
            @click="taskSummaryState.minimized = true"
          >
            <ChevronDown :size="14" />
          </RinButton>
        </RinRow>

        <div v-for="notice in visibleNotices" :key="notice.id" class="rin-task-float__item">
          <RinColumn :gap="2">
            <RinRow align="center" justify="between" :gap="2">
              <span class="rin-task-float__item-title">{{ translateTaskText(notice.title, t, notice.params) }}</span>
              <span v-if="notice.runAfter" class="rin-task-float__meta">
                {{ formatCountdown(notice.runAfter) }}
              </span>
            </RinRow>
            <p class="rin-task-float__item-desc">{{ translateTaskText(notice.description, t, notice.params) }}</p>
            <RinProgress
              v-if="notice.progress"
              :spinning="!notice.progress.indeterminate"
              :indeterminate="Boolean(notice.progress.indeterminate || notice.progress.total === 0)"
              :value="
                notice.progress.total > 0
                  ? Math.round((notice.progress.completed / notice.progress.total) * 100)
                  : 0
              "
              :tone="notice.tone === 'danger' ? 'danger' : notice.tone === 'warning' ? 'warning' : 'accent'"
              :label="
                notice.progress.total > 0
                  ? t('adminTasks.progressLabel', {
                      done: notice.progress.completed,
                      total: notice.progress.total,
                    })
                  : translateTaskText(notice.progress.phase, t, notice.params)
              "
            />
            <RinRow v-if="notice.action" justify="end" :gap="2">
              <RinButton
                type="button"
                size="sm"
                variant="primary"
                :loading="Boolean(busyIds[notice.id])"
                :disabled="Boolean(busyIds[notice.id])"
                @click="void onRunNoticeAction(notice.id)"
              >
                {{ translateTaskText(notice.action.label, t, notice.params) }}
              </RinButton>
            </RinRow>
          </RinColumn>
        </div>

        <div v-for="job in visibleJobs" :key="job.id" class="rin-task-float__item">
          <RinColumn :gap="2">
            <RinRow align="center" justify="between" :gap="2">
              <span class="rin-task-float__item-title">{{ jobDisplayTitle(job, t) }}</span>
              <span v-if="job.status === 'scheduled' && job.runAfter" class="rin-task-float__meta">
                {{ formatCountdown(job.runAfter) }}
              </span>
              <span v-else class="rin-task-float__meta">
                {{
                  t("adminTasks.progressLabel", {
                    done: job.completed + job.skipped + job.failed,
                    total: job.total,
                  })
                }}
              </span>
            </RinRow>
            <RinProgress
              v-if="job.status === 'running' || job.status === 'queued'"
              spinning
              :indeterminate="job.status === 'queued' || job.total <= 1"
              :value="jobProgressPercent(job)"
            />
            <RinRow v-if="job.status === 'scheduled'" justify="end" :gap="2">
              <RinButton
                type="button"
                size="sm"
                variant="secondary"
                :loading="Boolean(busyIds[job.id])"
                :disabled="Boolean(busyIds[job.id])"
                @click="void onRunJobNow(job.id)"
              >
                {{ t("adminTasks.runNow") }}
              </RinButton>
            </RinRow>
          </RinColumn>
        </div>

        <div v-for="fail in visibleFailures" :key="fail.id" class="rin-task-float__item">
          <RinColumn :gap="2">
            <RinRow align="center" justify="between" :gap="2">
              <span class="rin-task-float__item-title">{{ jobDisplayTitle(fail, t) }}</span>
              <RinButton
                type="button"
                variant="ghost"
                size="sm"
                :aria-label="t('adminTasks.dismiss')"
                @click="dismissTaskFailure(fail.id)"
              >
                <X :size="14" />
              </RinButton>
            </RinRow>
            <p v-if="fail.lastError" class="rin-task-float__item-desc">{{ fail.lastError }}</p>
            <RinRow v-if="fail.retryable" justify="end" :gap="2">
              <RinButton
                type="button"
                size="sm"
                variant="secondary"
                :loading="Boolean(busyIds[fail.id])"
                :disabled="Boolean(busyIds[fail.id])"
                @click="void onRetryJob(fail.id)"
              >
                {{ t("adminTasks.retry") }}
              </RinButton>
            </RinRow>
          </RinColumn>
        </div>

        <RinRow align="center" justify="between" :gap="2" class="rin-task-float__footer">
          <span v-if="extraCount > 0" class="rin-task-float__meta">
            {{ t("adminTasks.moreCount", { count: extraCount }) }}
          </span>
          <span v-else class="rin-task-float__meta" />
          <RinButton type="button" variant="ghost" size="sm" @click="router.push('/tasks')">
            {{ t("adminTasks.viewAll") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </aside>
  </Transition>
</template>

<style scoped lang="less" src="./tasks-ui.less"></style>
