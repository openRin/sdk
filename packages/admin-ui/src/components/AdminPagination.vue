<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinRow } from "@openrin/ui";
import { ChevronLeft, ChevronRight } from "lucide-vue-next";
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    page: number;
    pageSize: number;
    total: number;
    loading?: boolean;
  }>(),
  {
    loading: false,
  },
);

const emit = defineEmits<{
  change: [page: number];
}>();

const { t } = useAdminI18n();

const safePageSize = computed(() => Math.max(1, props.pageSize));
const totalPages = computed(() => Math.max(1, Math.ceil(props.total / safePageSize.value)));
const showPagination = computed(() => props.total > safePageSize.value);

function go(next: number) {
  const clamped = Math.max(1, Math.min(totalPages.value, Math.floor(next)));
  if (clamped !== props.page && !props.loading) {
    emit("change", clamped);
  }
}
</script>

<template>
  <RinRow
    v-if="showPagination"
    class="admin-pagination"
    :gap="3"
    align="center"
    justify="center"
    wrap
  >
    <RinButton
      type="button"
      size="sm"
      variant="secondary"
      :disabled="loading || page <= 1"
      @click="go(page - 1)"
    >
      <ChevronLeft :size="14" />
      <span>{{ t("common.prevPage") }}</span>
    </RinButton>
    <span class="rin-text" data-size="xs" data-tone="muted">
      {{ t("common.pageInfo", { page, totalPages }) }}
    </span>
    <RinButton
      type="button"
      size="sm"
      variant="secondary"
      :disabled="loading || page >= totalPages"
      @click="go(page + 1)"
    >
      <span>{{ t("common.nextPage") }}</span>
      <ChevronRight :size="14" />
    </RinButton>
  </RinRow>
</template>
