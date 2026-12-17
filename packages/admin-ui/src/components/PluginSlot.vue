<script setup lang="ts">
import { getAdminSlotItems } from "@openrin/admin-runtime";
import type { AdminSlotName } from "@openrin/plugin-kernel/admin";
import { computed } from "vue";

const props = defineProps<{
  name: AdminSlotName;
  slotProps?: Record<string, unknown>;
}>();

const items = computed(() => getAdminSlotItems(props.name));
</script>

<template>
  <template v-for="item in items" :key="item.id">
    <component :is="item.component" v-bind="slotProps ?? {}" />
  </template>
</template>
