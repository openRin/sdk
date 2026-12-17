<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton } from "@openrin/ui";
import AdminFloatingBar from "./AdminFloatingBar.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    selectedCount: number;
    label?: string;
    busy?: boolean;
  }>(),
  {
    busy: false,
  },
);

const emit = defineEmits<{
  clear: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <AdminFloatingBar
    :open="props.open"
    :label="props.label || t('adminBatch.selectedCount', { count: props.selectedCount })"
    wide
  >
    <template #leading>
      <RinButton
        type="button"
        variant="ghost"
        size="sm"
        :disabled="props.busy"
        @click="emit('clear')"
      >
        {{ t("adminBatch.clearSelection") }}
      </RinButton>
    </template>
    <template v-if="$slots.actions" #actions>
      <slot name="actions" />
    </template>
  </AdminFloatingBar>
</template>
