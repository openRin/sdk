<script setup lang="ts">
import { type SettingsFormState, useAdminI18n } from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import type { BuiltinNavItemDTO, SiteNavItemConfig } from "@openrin/contracts";
import { RinButton, RinColumn } from "@openrin/ui";
import { Compass, FolderPlus, Minus, Plus, RotateCcw } from "lucide-vue-next";
import { computed, ref } from "vue";
import NavItemDialog from "./NavItemDialog.vue";
import NavTreeRow, { type NavDragPayload, type NavDropTarget } from "./NavTreeRow.vue";
import {
  buildDisplayNavRows,
  buildFullNavConfigList,
  countTotalNavItems,
  createCustomNavId,
  createGroupNavId,
  type DisplayNavRow,
  extractChildToTopLevel,
  hasFoldDivider,
  indentLeafIntoPreviousGroup,
  insertFoldDivider,
  MAX_NAV_ITEMS,
  moveChildItem,
  moveChildToGroup,
  moveTopLevelItem,
  nestLeafIntoGroup,
  outdentChildFromGroup,
  removeFoldDivider,
  reorderChildByKeyboard,
  reorderTopLevelByKeyboard,
  ungroupNavItem,
} from "./nav-helpers.ts";

const props = defineProps<{ form: SettingsFormState }>();
const { locale, t } = useAdminI18n();

const dialogOpen = ref(false);
const dialogMode = ref<"custom" | "group">("custom");
const editingItem = ref<SiteNavItemConfig | null>(null);
const editingBuiltin = ref<BuiltinNavItemDTO | null>(null);
const editingFullIndex = ref<number | null>(null);
const editingParentIndex = ref<number | null>(null);
const editingChildIndex = ref<number | null>(null);
const dragging = ref<NavDragPayload | null>(null);

const fullList = computed(() =>
  buildFullNavConfigList(props.form.navigation, props.form.builtinNavItems),
);
const displayRows = computed(() =>
  buildDisplayNavRows(
    fullList.value,
    props.form.builtinNavItems,
    locale.value,
    props.form.defaultLocale,
  ),
);
const hasCustomItems = computed(() =>
  displayRows.value.some(
    (r) =>
      r.item.kind === "custom" ||
      r.item.kind === "group" ||
      (r.children?.some((c) => c.item.kind === "custom") ?? false),
  ),
);
const dividerExists = computed(() => hasFoldDivider(fullList.value));
const canAddItem = computed(() => countTotalNavItems(fullList.value) < MAX_NAV_ITEMS);

function updateNav(transform: (list: SiteNavItemConfig[]) => SiteNavItemConfig[]) {
  const current = buildFullNavConfigList(props.form.navigation, props.form.builtinNavItems);
  props.form.navigation = transform(current);
}

function handleToggleVisible(row: DisplayNavRow, visible: boolean) {
  updateNav((next) => {
    if (row.parentFullIndex !== undefined && row.childIndex !== undefined) {
      const child = next[row.parentFullIndex]?.children?.[row.childIndex];
      if (child) child.visible = visible;
    } else if (next[row.fullIndex]) {
      next[row.fullIndex]!.visible = visible;
    }
    return next;
  });
}

function handleDelete(row: DisplayNavRow) {
  if (row.item.kind !== "custom") return;
  updateNav((next) => {
    if (row.parentFullIndex !== undefined && row.childIndex !== undefined) {
      next[row.parentFullIndex]?.children?.splice(row.childIndex, 1);
    } else {
      next.splice(row.fullIndex, 1);
    }
    return next;
  });
}

function handleUngroup(row: DisplayNavRow) {
  updateNav((next) => ungroupNavItem(next, row.fullIndex));
}

function handleAddDivider() {
  updateNav((next) => insertFoldDivider(next));
}

function handleRemoveDivider() {
  updateNav((next) => removeFoldDivider(next));
}

function handleDragStart(payload: NavDragPayload) {
  dragging.value = payload;
}

function handleDragEnd() {
  dragging.value = null;
}

function handleDropTarget(target: NavDropTarget) {
  const src = dragging.value;
  dragging.value = null;
  if (!src) return;
  updateNav((next) => {
    const srcIsChild = src.parentFullIndex !== undefined && src.childIndex !== undefined;
    const dstIsChild = target.parentFullIndex !== undefined && target.childIndex !== undefined;

    if (target.position === "inside") {
      if (srcIsChild) {
        return moveChildToGroup(next, src.parentFullIndex!, src.childIndex!, target.fullIndex);
      }
      return nestLeafIntoGroup(next, src.fullIndex, target.fullIndex);
    }

    if (dstIsChild) {
      const insertAt = target.position === "before" ? target.childIndex! : target.childIndex! + 1;
      if (srcIsChild) {
        if (src.parentFullIndex === target.parentFullIndex) {
          return moveChildItem(next, src.parentFullIndex!, src.childIndex!, insertAt);
        }
        return moveChildToGroup(
          next,
          src.parentFullIndex!,
          src.childIndex!,
          target.parentFullIndex!,
          insertAt,
        );
      }
      return nestLeafIntoGroup(next, src.fullIndex, target.parentFullIndex!, insertAt);
    }

    const insertAt = target.position === "before" ? target.fullIndex : target.fullIndex + 1;
    if (srcIsChild) {
      return extractChildToTopLevel(next, src.parentFullIndex!, src.childIndex!, insertAt);
    }
    return moveTopLevelItem(next, src.fullIndex, insertAt);
  });
}

function handleKeyAction(row: DisplayNavRow, key: "up" | "down" | "indent" | "outdent") {
  updateNav((next) => {
    if (row.parentFullIndex !== undefined && row.childIndex !== undefined) {
      if (key === "up")
        return reorderChildByKeyboard(next, row.parentFullIndex, row.childIndex, -1);
      if (key === "down")
        return reorderChildByKeyboard(next, row.parentFullIndex, row.childIndex, 1);
      if (key === "outdent")
        return outdentChildFromGroup(next, row.parentFullIndex, row.childIndex);
      return next;
    }
    if (key === "up") return reorderTopLevelByKeyboard(next, row.fullIndex, -1);
    if (key === "down") return reorderTopLevelByKeyboard(next, row.fullIndex, 1);
    if (key === "indent") return indentLeafIntoPreviousGroup(next, row.fullIndex);
    return next;
  });
}

function openAddDialog(mode: "custom" | "group") {
  dialogMode.value = mode;
  editingItem.value = null;
  editingBuiltin.value = null;
  editingFullIndex.value = null;
  editingParentIndex.value = null;
  editingChildIndex.value = null;
  dialogOpen.value = true;
}

function openEditDialog(row: DisplayNavRow) {
  dialogMode.value = row.item.kind === "group" ? "group" : "custom";
  editingItem.value = {
    ...row.item,
    ...(row.item.labels ? { labels: { ...row.item.labels } } : {}),
    ...(row.item.children
      ? {
          children: row.item.children.map((c) => ({
            ...c,
            ...(c.labels ? { labels: { ...c.labels } } : {}),
          })),
        }
      : {}),
  };
  editingBuiltin.value = row.builtin;
  editingFullIndex.value = row.parentFullIndex !== undefined ? null : row.fullIndex;
  editingParentIndex.value = row.parentFullIndex ?? null;
  editingChildIndex.value = row.childIndex ?? null;
  dialogOpen.value = true;
}

function handleDialogSave(saved: SiteNavItemConfig) {
  updateNav((next) => {
    if (editingParentIndex.value !== null && editingChildIndex.value !== null) {
      const children = next[editingParentIndex.value]?.children;
      if (
        children?.[editingChildIndex.value] &&
        (saved.kind === "builtin" || saved.kind === "custom")
      ) {
        children[editingChildIndex.value] = saved as NonNullable<
          SiteNavItemConfig["children"]
        >[number];
      }
    } else if (editingFullIndex.value !== null && next[editingFullIndex.value]) {
      next[editingFullIndex.value] = saved;
    } else {
      const id =
        saved.id || (saved.kind === "group" ? createGroupNavId(next) : createCustomNavId(next));
      next.push({ ...saved, id });
    }
    return next;
  });
}
</script>

<template>
  <AdminSectionCard
    :title="t('adminSettings.navSection')"
    :description="t('adminSettings.navSectionDesc')"
  >
    <template #icon><Compass :size="16" class="nav-muted-icon" /></template>

    <template #actions>
      <RinButton
        v-if="props.form.navigation !== null"
        type="button" variant="ghost" size="sm"
        @click="props.form.navigation = null"
      >
        <RotateCcw :size="14" />
        <span>{{ t("adminSettings.navResetDefault") }}</span>
      </RinButton>
      <RinButton
        v-if="!dividerExists"
        type="button" variant="ghost" size="sm"
        :disabled="!canAddItem"
        @click="handleAddDivider"
      >
        <Minus :size="14" />
        <span>{{ t("adminSettings.navAddFoldDivider") }}</span>
      </RinButton>
      <RinButton
        type="button" variant="secondary" size="sm"
        :disabled="!canAddItem"
        @click="openAddDialog('group')"
      >
        <FolderPlus :size="14" />
        <span>{{ t("adminSettings.navAddGroup") }}</span>
      </RinButton>
      <RinButton
        type="button" variant="secondary" size="sm"
        :disabled="!canAddItem"
        @click="openAddDialog('custom')"
      >
        <Plus :size="14" />
        <span>{{ t("adminSettings.navAddLink") }}</span>
      </RinButton>
    </template>

    <p v-if="displayRows.length === 0" class="rin-text nav-empty" data-size="xs" data-tone="muted">
      {{ t("adminSettings.navEmpty") }}
    </p>

    <RinColumn v-else :gap="2">
      <p class="rin-text nav-drag-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.navDragHint") }}
      </p>
      <RinColumn :gap="0" class="nav-list">
        <NavTreeRow
          v-for="row in displayRows"
          :key="row.item.id"
          :row="row"
          :dragging="dragging"
          :has-custom-items="hasCustomItems"
          @toggle-visible="handleToggleVisible"
          @edit="openEditDialog"
          @delete="handleDelete"
          @ungroup="handleUngroup"
          @remove-divider="handleRemoveDivider"
          @drag-start="handleDragStart"
          @drag-end="handleDragEnd"
          @drop-target="handleDropTarget"
          @key-action="handleKeyAction"
        />
      </RinColumn>
    </RinColumn>

    <NavItemDialog
      v-model:open="dialogOpen"
      :item="editingItem"
      :mode="dialogMode"
      :builtin="editingBuiltin"
      :enabled-locales="props.form.enabledLocales"
      :default-locale="props.form.defaultLocale"
      @save="handleDialogSave"
    />
  </AdminSectionCard>
</template>

<style scoped lang="less">
.nav-muted-icon { color: var(--rin-text-muted); flex-shrink: 0; }
.nav-drag-hint { margin: 0; }
.nav-empty {
  margin: 0; padding: 1.25rem 0.75rem; text-align: center;
  border-radius: var(--rin-radius-md); border: 1px dashed var(--rin-border);
}
.nav-list {
  border: 1px solid var(--rin-border); border-radius: var(--rin-radius-md);
  overflow: hidden; background: var(--rin-surface);
}
</style>
