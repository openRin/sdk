<script setup lang="ts">
import type { AdminTranslateFn } from "@openrin/admin-runtime";
import { TASK_RETENTION_LIMITS, type TaskRetentionPolicy } from "@openrin/contracts";
import { RinButton, RinColumn, RinDialog, RinInput, RinRow } from "@openrin/ui";
import { ref, watch } from "vue";

const props = defineProps<{
  open: boolean;
  policy: TaskRetentionPolicy;
  t: AdminTranslateFn;
  loading?: boolean;
  saving?: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  save: [policy: TaskRetentionPolicy];
}>();

const maxAgeDays = ref(String(props.policy.maxAgeDays));
const maxCount = ref(String(props.policy.maxCount));
const errorMessage = ref("");

watch(
  () => [props.open, props.policy.maxAgeDays, props.policy.maxCount] as const,
  ([isOpen, age, count]) => {
    if (!isOpen) return;
    maxAgeDays.value = String(age);
    maxCount.value = String(count);
    errorMessage.value = "";
  },
  { immediate: true },
);

function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) ? num : null;
}

function handleSave() {
  const age = parseStrictInt(maxAgeDays.value);
  const count = parseStrictInt(maxCount.value);
  const ageValid =
    age !== null &&
    age >= TASK_RETENTION_LIMITS.minAgeDays &&
    age <= TASK_RETENTION_LIMITS.maxAgeDays;
  const countValid =
    count !== null &&
    (count === 0 ||
      (count >= TASK_RETENTION_LIMITS.minEnabledCount && count <= TASK_RETENTION_LIMITS.maxCount));

  if (!ageValid || !countValid || (age === 0 && count === 0)) {
    errorMessage.value = props.t("adminTasks.retentionInvalid");
    return;
  }
  errorMessage.value = "";
  emit("save", { maxAgeDays: age, maxCount: count });
}
</script>

<template>
  <RinDialog
    :open="open"
    :title="t('adminTasks.autoCleanupTitle')"
    :description="t('adminTasks.autoCleanupDesc')"
    :close-label="t('adminTasks.close')"
    top-layer
    @update:open="(val) => emit('update:open', val)"
  >
    <form class="rin-task-retention-form" @submit.prevent="handleSave">
      <RinColumn :gap="3">
        <RinColumn :gap="1">
          <RinInput
            v-model="maxAgeDays"
            type="number"
            :min="TASK_RETENTION_LIMITS.minAgeDays"
            :max="TASK_RETENTION_LIMITS.maxAgeDays"
            :disabled="loading || saving"
            :label="t('adminTasks.retentionMaxAgeLabel')"
            @update:model-value="errorMessage = ''"
          />
          <p class="rin-task-retention-hint">{{ t("adminTasks.retentionMaxAgeHint") }}</p>
        </RinColumn>

        <RinColumn :gap="1">
          <RinInput
            v-model="maxCount"
            type="number"
            :min="TASK_RETENTION_LIMITS.minCount"
            :max="TASK_RETENTION_LIMITS.maxCount"
            :disabled="loading || saving"
            :label="t('adminTasks.retentionMaxCountLabel')"
            @update:model-value="errorMessage = ''"
          />
          <p class="rin-task-retention-hint">{{ t("adminTasks.retentionMaxCountHint") }}</p>
        </RinColumn>

        <p v-if="errorMessage" class="rin-task-retention-error" role="alert">{{ errorMessage }}</p>

        <RinRow align="center" justify="end" :gap="2" class="rin-task-retention-footer">
          <RinButton
            type="button"
            size="sm"
            variant="secondary"
            :disabled="saving"
            @click="emit('update:open', false)"
          >
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton
            type="submit"
            size="sm"
            variant="primary"
            :loading="saving"
            :disabled="loading"
          >
            {{ t("common.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>

<style scoped lang="less">
.rin-task-retention-form {
  display: block;
}

.rin-task-retention-hint {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.4;
  color: var(--rin-text-muted);
}

.rin-task-retention-error {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.4;
  color: var(--rin-danger);
}

.rin-task-retention-footer {
  padding-top: 0.625rem;
  border-top: 1px solid var(--rin-border);
}
</style>
