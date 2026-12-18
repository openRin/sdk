<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinDialog, RinRow } from "@openrin/ui";
import { AlertTriangle, ShieldAlert } from "lucide-vue-next";

const open = defineModel<boolean>("open", { default: false });

const emit = defineEmits<{
  confirm: [];
}>();

const { t } = useAdminI18n();

function handleConfirm() {
  emit("confirm");
}
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminPlugins.devWarningTitle')" size="md">
    <RinColumn :gap="4">
      <div class="dev-warning-box" role="alert">
        <AlertTriangle :size="18" class="dev-warning-icon" />
        <p class="dev-warning-text">
          {{ t("adminPlugins.devWarningBody") }}
        </p>
      </div>

      <div class="dev-safety-box">
        <ShieldAlert :size="18" class="dev-safety-icon" />
        <p class="dev-safety-text">
          {{ t("adminPlugins.devWarningBackupTip") }}
        </p>
      </div>

      <RinRow justify="end" :gap="2" class="dev-warning-actions">
        <RinButton variant="secondary" @click="open = false">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton variant="danger" @click="handleConfirm">
          {{ t("adminPlugins.devWarningConfirm") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less">
.dev-warning-box,
.dev-safety-box {
  display: flex;
  align-items: flex-start;
  gap: 0.625rem;
  padding: 0.875rem 1rem;
  border-radius: var(--rin-radius-md);
  font-size: 0.875rem;
  line-height: 1.55;
}

.dev-warning-box {
  border: 1px solid color-mix(in srgb, var(--rin-warning) 38%, var(--rin-border));
  background: color-mix(in srgb, var(--rin-warning) 10%, var(--rin-surface));
  color: var(--rin-text);
}

.dev-warning-icon {
  color: var(--rin-warning);
  flex-shrink: 0;
  margin-top: 2px;
}

.dev-safety-box {
  border: 1px solid color-mix(in srgb, var(--rin-danger) 35%, var(--rin-border));
  background: color-mix(in srgb, var(--rin-danger) 8%, var(--rin-surface));
  color: var(--rin-danger);
}

.dev-safety-icon {
  color: var(--rin-danger);
  flex-shrink: 0;
  margin-top: 2px;
}

.dev-warning-text,
.dev-safety-text {
  margin: 0;
}

.dev-safety-text {
  font-weight: 500;
}

.dev-warning-actions {
  padding-top: var(--rin-space-2);
  border-top: 1px solid var(--rin-border);
}
</style>
