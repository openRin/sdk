<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinCheckbox, RinColumn, RinRow } from "@openrin/ui";
import { Folder, FolderMinus, GripVertical, Lock, Pencil } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import type { DisplayAdminMenuRow } from "./admin-menu-ops.ts";

export interface AdminMenuDragPayload {
  kind: "item" | "group";
  fullIndex: number;
  parentFullIndex?: number;
  childIndex?: number;
}

export interface AdminMenuDropTarget {
  fullIndex: number;
  parentFullIndex?: number;
  childIndex?: number;
  position: "before" | "after" | "inside";
}

const props = defineProps<{
  row: DisplayAdminMenuRow;
  isChild?: boolean;
  dragging: AdminMenuDragPayload | null;
}>();

const emit = defineEmits<{
  toggleVisible: [row: DisplayAdminMenuRow, visible: boolean];
  edit: [row: DisplayAdminMenuRow];
  ungroup: [row: DisplayAdminMenuRow];
  dragStart: [payload: AdminMenuDragPayload, event: DragEvent];
  dragEnd: [];
  dropTarget: [target: AdminMenuDropTarget];
  keyAction: [row: DisplayAdminMenuRow, key: "up" | "down" | "indent" | "outdent"];
}>();

const { t } = useAdminI18n();
const dropPos = ref<"before" | "after" | "inside" | null>(null);
const emptyDrop = ref(false);

watch(
  () => props.dragging,
  (next) => {
    if (!next) {
      dropPos.value = null;
      emptyDrop.value = false;
    }
  },
);

const isGroup = computed(() => props.row.item.kind === "group");
const isCollapsedGroup = computed(
  () => props.row.item.kind === "group" && Boolean(props.row.item.collapsed),
);
const canNestIntoSelf = computed(
  () =>
    isGroup.value &&
    !props.isChild &&
    props.dragging !== null &&
    props.dragging.kind === "item" &&
    props.dragging.parentFullIndex !== props.row.fullIndex,
);
const isSelfDragging = computed(() => {
  if (!props.dragging) return false;
  if (props.isChild) {
    return (
      props.dragging.parentFullIndex === props.row.parentFullIndex &&
      props.dragging.childIndex === props.row.childIndex
    );
  }
  return (
    props.dragging.parentFullIndex === undefined && props.dragging.fullIndex === props.row.fullIndex
  );
});

const isPlugin = computed(() => props.row.origin === "plugins");

function makePayload(): AdminMenuDragPayload {
  return {
    kind: props.row.item.kind,
    fullIndex: props.row.fullIndex,
    ...(props.row.parentFullIndex !== undefined
      ? { parentFullIndex: props.row.parentFullIndex }
      : {}),
    ...(props.row.childIndex !== undefined ? { childIndex: props.row.childIndex } : {}),
  };
}

function handleDragStart(event: DragEvent) {
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", props.row.item.id);
  }
  emit("dragStart", makePayload(), event);
}

function handleDragOver(event: DragEvent) {
  if (!props.dragging || isSelfDragging.value) return;
  if (props.isChild && props.dragging.kind === "group") return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const ratio = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
  if (canNestIntoSelf.value && ratio > 0.25 && ratio < 0.75) {
    dropPos.value = "inside";
  } else {
    dropPos.value = ratio < 0.5 ? "before" : "after";
  }
}

function handleDrop(event: DragEvent) {
  if (!dropPos.value || !props.dragging) return;
  event.preventDefault();
  const position = dropPos.value;
  dropPos.value = null;
  emit("dropTarget", {
    fullIndex: props.row.fullIndex,
    position,
    ...(props.row.parentFullIndex !== undefined
      ? { parentFullIndex: props.row.parentFullIndex }
      : {}),
    ...(props.row.childIndex !== undefined ? { childIndex: props.row.childIndex } : {}),
  });
}

function handleEmptyDragOver(event: DragEvent) {
  if (!canNestIntoSelf.value) return;
  event.preventDefault();
  emptyDrop.value = true;
}

function handleEmptyDrop(event: DragEvent) {
  if (!canNestIntoSelf.value) return;
  event.preventDefault();
  emptyDrop.value = false;
  emit("dropTarget", { fullIndex: props.row.fullIndex, position: "inside" });
}

function handleDragLeave(event: DragEvent) {
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (current && related && current.contains(related)) return;
  dropPos.value = null;
}

function handleKeydown(event: KeyboardEvent) {
  if (!event.altKey) return;
  if (event.key === "ArrowUp") {
    event.preventDefault();
    emit("keyAction", props.row, "up");
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    emit("keyAction", props.row, "down");
  } else if (event.key === "ArrowRight" && !props.isChild && !isGroup.value) {
    event.preventDefault();
    emit("keyAction", props.row, "indent");
  } else if (event.key === "ArrowLeft" && props.isChild) {
    event.preventDefault();
    emit("keyAction", props.row, "outdent");
  }
}
</script>

<template>
  <div
    class="nav-tree-row"
    :data-hidden="row.item.visible ? undefined : 'true'"
    :data-dragging="isSelfDragging ? 'true' : undefined"
  >
    <RinRow
      align="center" justify="between" :gap="2"
      :class="['nav-tree-row--inner', isChild && 'nav-tree-row--child']"
      draggable="true" tabindex="0"
      :data-drop="dropPos ?? undefined"
      @dragstart.stop="handleDragStart"
      @dragend.stop="emit('dragEnd')"
      @dragover.stop="handleDragOver"
      @dragleave.stop="handleDragLeave"
      @drop.stop="handleDrop"
      @keydown.stop="handleKeydown"
    >
      <RinRow align="center" :gap="2" class="nav-row-main">
        <span class="nav-drag-handle" aria-hidden="true"><GripVertical :size="14" /></span>
        <RinCheckbox
          :model-value="row.locked ? true : row.item.visible"
          :disabled="row.locked"
          :title="row.locked ? t('adminSettings.adminMenuSettingsLockedHint') : undefined"
          :aria-label="`${t('adminSettings.adminMenuVisibleLabel')}: ${row.displayLabel}`"
          @update:model-value="emit('toggleVisible', row, $event)"
        />
        <RinColumn :gap="0" class="nav-row-info">
          <RinRow align="center" :gap="2" wrap>
            <Folder v-if="isGroup" :size="14" class="nav-muted-icon" aria-hidden="true" />
            <span class="rin-text nav-truncate" data-size="sm" data-weight="medium">
              {{ row.displayLabel }}
            </span>
            <RinBadge v-if="isGroup" tone="accent">
              {{ t("adminSettings.navGroupBadge") }}
            </RinBadge>
            <RinBadge v-else-if="isPlugin" tone="accent">
              {{ t("adminSettings.adminMenuBadgePlugin") }}
            </RinBadge>
            <span v-if="isGroup" class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminSettings.navGroupCount", { count: row.children?.length ?? 0 }) }}<template v-if="isCollapsedGroup"> · {{ t("adminSettings.adminMenuBadgeCollapsed") }}</template>
            </span>
            <span v-else-if="isCollapsedGroup" class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminSettings.adminMenuBadgeCollapsed") }}
            </span>
            <Lock
              v-if="row.locked"
              :size="12"
              class="nav-muted-icon"
              :title="t('adminSettings.adminMenuSettingsLockedHint')"
              aria-hidden="true"
            />
          </RinRow>
          <span v-if="!isGroup" class="nav-row-path nav-truncate" :title="row.pathText">{{ row.pathText }}</span>
        </RinColumn>
      </RinRow>

      <RinRow v-if="isGroup" align="center" :gap="1" class="nav-row-actions">
        <RinButton
          type="button" variant="ghost" size="sm" class="nav-icon-btn"
          :aria-label="t('common.edit')" :title="t('common.edit')"
          @click="emit('edit', row)"
        >
          <Pencil :size="14" />
        </RinButton>
        <RinButton
          type="button" variant="ghost" size="sm" class="nav-icon-btn"
          :aria-label="t('adminSettings.navUngroup')" :title="t('adminSettings.navUngroup')"
          @click="emit('ungroup', row)"
        >
          <FolderMinus :size="14" />
        </RinButton>
      </RinRow>
    </RinRow>

    <div v-if="isGroup" class="nav-group-children">
      <AdminMenuTreeRow
        v-for="child in row.children"
        :key="child.item.id"
        :row="child"
        is-child
        :dragging="dragging"
        @toggle-visible="(r, v) => emit('toggleVisible', r, v)"
        @edit="(r) => emit('edit', r)"
        @ungroup="(r) => emit('ungroup', r)"
        @drag-start="(p, e) => emit('dragStart', p, e)"
        @drag-end="emit('dragEnd')"
        @drop-target="(t) => emit('dropTarget', t)"
        @key-action="(r, k) => emit('keyAction', r, k)"
      />
      <p
        v-if="!row.children || row.children.length === 0"
        class="nav-group-empty"
        :data-drop="emptyDrop ? 'inside' : undefined"
        @dragover.stop="handleEmptyDragOver"
        @dragleave.stop="emptyDrop = false"
        @drop.stop="handleEmptyDrop"
      >
        {{ t("adminSettings.navGroupEmptyDrop") }}
      </p>
    </div>
  </div>
</template>

<style src="./nav-tree-row.less" scoped lang="less" />
