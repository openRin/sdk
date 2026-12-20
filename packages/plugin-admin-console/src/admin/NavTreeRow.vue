<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinCheckbox, RinColumn, RinRow } from "@openrin/ui";
import { ExternalLink, Folder, FolderMinus, GripVertical, Pencil, Trash2 } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import type { DisplayNavRow } from "./nav-helpers.ts";

export interface NavDragPayload {
  kind: "builtin" | "custom" | "group" | "divider";
  fullIndex: number;
  parentFullIndex?: number;
  childIndex?: number;
}

export interface NavDropTarget {
  fullIndex: number;
  parentFullIndex?: number;
  childIndex?: number;
  position: "before" | "after" | "inside";
}

const props = defineProps<{
  row: DisplayNavRow;
  isChild?: boolean;
  dragging: NavDragPayload | null;
  hasCustomItems?: boolean;
}>();

const emit = defineEmits<{
  toggleVisible: [row: DisplayNavRow, visible: boolean];
  edit: [row: DisplayNavRow];
  delete: [row: DisplayNavRow];
  ungroup: [row: DisplayNavRow];
  removeDivider: [];
  dragStart: [payload: NavDragPayload, event: DragEvent];
  dragEnd: [];
  dropTarget: [target: NavDropTarget];
  keyAction: [row: DisplayNavRow, key: "up" | "down" | "indent" | "outdent"];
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
const isDivider = computed(() => props.row.item.kind === "divider");
const isCustom = computed(() => props.row.item.kind === "custom");
const canNestIntoSelf = computed(
  () =>
    isGroup.value &&
    !props.isChild &&
    props.dragging !== null &&
    (props.dragging.kind === "builtin" || props.dragging.kind === "custom") &&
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

function makePayload(): NavDragPayload {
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
  if (props.isChild && (props.dragging.kind === "group" || props.dragging.kind === "divider")) {
    return;
  }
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
  } else if (event.key === "ArrowRight" && !props.isChild && !isGroup.value && !isDivider.value) {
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
    v-if="isDivider"
    class="nav-tree-row nav-tree-row--divider"
    draggable="true"
    tabindex="0"
    :data-dragging="isSelfDragging ? 'true' : undefined"
    :data-drop="dropPos ?? undefined"
    @dragstart.stop="handleDragStart"
    @dragend.stop="emit('dragEnd')"
    @dragover.stop="handleDragOver"
    @dragleave.stop="handleDragLeave" @drop.stop="handleDrop" @keydown.stop="handleKeydown"
  >
    <RinRow align="center" :gap="2">
      <span class="nav-drag-handle" aria-hidden="true"><GripVertical :size="14" /></span>
      <span class="nav-divider-line" aria-hidden="true" />
      <span class="nav-divider-label">{{ t("adminSettings.navFoldDividerLabel") }}</span>
      <span class="nav-divider-line" aria-hidden="true" />
      <RinButton
        type="button" variant="ghost" size="sm" class="nav-icon-btn nav-icon-btn--danger"
        :aria-label="t('adminSettings.navRemoveFoldDivider')"
        :title="t('adminSettings.navRemoveFoldDivider')"
        @click="emit('removeDivider')"
      >
        <Trash2 :size="13" />
      </RinButton>
    </RinRow>
  </div>

  <div v-else class="nav-tree-row" :data-hidden="row.item.visible ? undefined : 'true'" :data-dragging="isSelfDragging ? 'true' : undefined">
    <RinRow
      align="center" justify="between" :gap="2"
      :class="['nav-tree-row--inner', isChild && 'nav-tree-row--child']"
      draggable="true" tabindex="0"
      :data-drop="dropPos ?? undefined"
      @dragstart.stop="handleDragStart"
      @dragend.stop="emit('dragEnd')"
      @dragover.stop="handleDragOver"
      @dragleave.stop="handleDragLeave" @drop.stop="handleDrop" @keydown.stop="handleKeydown"
    >
      <RinRow align="center" :gap="2" class="nav-row-main">
        <span class="nav-drag-handle" aria-hidden="true"><GripVertical :size="14" /></span>
        <RinCheckbox
          :model-value="row.item.visible"
          :aria-label="`${t('adminSettings.navVisibleLabel')}: ${row.displayLabel}`"
          @update:model-value="emit('toggleVisible', row, $event)"
        />
        <RinColumn :gap="0" class="nav-row-info">
          <RinRow align="center" :gap="2" wrap>
            <span v-if="row.iconPreviewSrc" class="nav-row-icon" aria-hidden="true">
              <img :src="row.iconPreviewSrc" alt="" class="nav-row-icon-img" />
            </span>
            <Folder v-else-if="isGroup" :size="14" class="nav-muted-icon" aria-hidden="true" />
            <span class="rin-text nav-truncate" data-size="sm" data-weight="medium">
              {{ row.displayLabel }}
            </span>
            <RinBadge :tone="isGroup ? 'accent' : row.item.kind === 'builtin' ? 'muted' : 'accent'">
              {{
                isGroup
                  ? t("adminSettings.navGroupBadge")
                  : row.item.kind === "builtin"
                    ? t("adminSettings.navBuiltinBadge")
                    : t("adminSettings.navCustomBadge")
              }}
            </RinBadge>
            <span v-if="isGroup" class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminSettings.navGroupCount", { count: row.children?.length ?? 0 }) }}
            </span>
            <ExternalLink v-if="row.item.external" :size="12" class="nav-muted-icon" aria-hidden="true" />
          </RinRow>
          <span v-if="!isGroup" class="nav-row-path nav-truncate" :title="row.pathText">{{ row.pathText }}</span>
        </RinColumn>
      </RinRow>

      <RinRow align="center" :gap="1" class="nav-row-actions">
        <RinButton
          type="button" variant="ghost" size="sm" class="nav-icon-btn"
          :aria-label="t('common.edit')" :title="t('common.edit')"
          @click="emit('edit', row)"
        >
          <Pencil :size="14" />
        </RinButton>
        <RinButton
          v-if="isGroup"
          type="button" variant="ghost" size="sm" class="nav-icon-btn"
          :aria-label="t('adminSettings.navUngroup')" :title="t('adminSettings.navUngroup')"
          @click="emit('ungroup', row)"
        >
          <FolderMinus :size="14" />
        </RinButton>
        <RinButton
          v-else-if="isCustom"
          type="button" variant="ghost" size="sm" class="nav-icon-btn nav-icon-btn--danger"
          :aria-label="t('common.delete')" :title="t('common.delete')"
          @click="emit('delete', row)"
        >
          <Trash2 :size="14" />
        </RinButton>
        <span v-else-if="hasCustomItems" class="nav-icon-spacer" aria-hidden="true" />
      </RinRow>
    </RinRow>

    <div v-if="isGroup" class="nav-group-children">
      <NavTreeRow
        v-for="child in row.children"
        :key="child.item.id"
        :row="child"
        is-child
        :dragging="dragging"
        :has-custom-items="hasCustomItems"
        @toggle-visible="(r, v) => emit('toggleVisible', r, v)"
        @edit="(r) => emit('edit', r)"
        @delete="(r) => emit('delete', r)"
        @ungroup="(r) => emit('ungroup', r)"
        @remove-divider="emit('removeDivider')"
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
