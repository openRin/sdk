<script setup lang="ts">
import {
  adminBootstrapState,
  adminNavItems,
  classifyAdminNavOrigin,
  resolveAdminPluginMeta,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import type { AdminMenuGroupItemConfig, AdminMenuItemConfig } from "@openrin/contracts";
import { RinButton, RinColumn } from "@openrin/ui";

interface ResourceManifestLike {
  pluginId: string;
  id: string;
  label: string | Record<string, string>;
  navOrder?: number;
}

import { FolderPlus, PanelLeft, RotateCcw } from "lucide-vue-next";
import { computed, ref } from "vue";
import AdminMenuGroupDialog from "./AdminMenuGroupDialog.vue";
import AdminMenuTreeRow, {
  type AdminMenuDragPayload,
  type AdminMenuDropTarget,
} from "./AdminMenuTreeRow.vue";
import {
  type AdminMenuCatalogEntry,
  buildDisplayAdminMenuRows,
  buildFullAdminMenuList,
  canAddAdminMenuGroup,
  createAdminGroupId,
  type DisplayAdminMenuRow,
  extractAdminChildToTopLevel,
  indentAdminItemIntoPreviousGroup,
  moveAdminChildItem,
  moveAdminChildToGroup,
  moveAdminTopLevelItem,
  nestAdminItemIntoGroup,
  outdentAdminChildFromGroup,
  reorderAdminChildByKeyboard,
  reorderAdminTopLevelByKeyboard,
  ungroupAdminMenuItem,
} from "./admin-menu-ops.ts";

const props = defineProps<{ form: SettingsFormState }>();
const { locale, t, tryT, tDynamic } = useAdminI18n();

const dialogOpen = ref(false);
const editingGroup = ref<AdminMenuGroupItemConfig | null>(null);
const editingIndex = ref<number | null>(null);
const dragging = ref<AdminMenuDragPayload | null>(null);

const isExternalPlugin = (pluginId: string): boolean =>
  !resolveAdminPluginMeta(pluginId, locale.value, tryT).builtin;

const catalog = computed<AdminMenuCatalogEntry[]>(() => {
  const existingPluginIds = new Set<string>();
  for (const item of adminNavItems.value) {
    if (item.featureId) existingPluginIds.add(item.featureId);
    if (item.id) existingPluginIds.add(item.id);
  }
  const existingPaths = new Set(adminNavItems.value.map((item) => item.to));
  const navEntries: AdminMenuCatalogEntry[] = adminNavItems.value.map((item) => ({
    id: item.id,
    to: item.to,
    label: item.labelKey ? tDynamic(item.labelKey) : (item.label ?? item.id),
    section: item.section ?? "content",
    order: item.order ?? 100,
    pluginId: item.pluginId,
    origin: classifyAdminNavOrigin(item, isExternalPlugin),
  }));

  const manifests = (adminBootstrapState.resourceManifests ?? []) as ResourceManifestLike[];
  for (const r of manifests) {
    const targetPath = `/resources/${r.pluginId}/${r.id}`;
    if (existingPaths.has(targetPath) || existingPluginIds.has(r.pluginId)) continue;
    const translated = tryT(`adminResource.res_${r.pluginId}_${r.id}`);
    const label =
      translated ??
      (typeof r.label === "string" ? r.label : (r.label?.[locale.value] ?? r.label?.en ?? r.id));
    navEntries.push({
      id: `resource:${r.pluginId}:${r.id}`,
      to: targetPath,
      label,
      section: "content",
      order: r.navOrder ?? 100,
      pluginId: r.pluginId,
      origin: classifyAdminNavOrigin(
        { pluginId: r.pluginId, section: "content" },
        isExternalPlugin,
      ),
    });
  }
  return navEntries;
});

const catalogMap = computed(() => new Map(catalog.value.map((entry) => [entry.id, entry])));

const fullList = computed(() =>
  buildFullAdminMenuList(props.form.adminMenu, catalog.value, isExternalPlugin),
);
const displayRows = computed(() =>
  buildDisplayAdminMenuRows(
    fullList.value,
    catalogMap.value,
    locale.value,
    props.form.defaultLocale,
  ),
);
const canAddGroup = computed(() => canAddAdminMenuGroup(fullList.value));

function updateMenu(transform: (list: AdminMenuItemConfig[]) => AdminMenuItemConfig[]) {
  const current = buildFullAdminMenuList(props.form.adminMenu, catalog.value, isExternalPlugin);
  props.form.adminMenu = transform(current);
}

function handleToggleVisible(row: DisplayAdminMenuRow, visible: boolean) {
  if (row.locked) return;
  updateMenu((next) => {
    if (row.parentFullIndex !== undefined && row.childIndex !== undefined) {
      const parent = next[row.parentFullIndex];
      if (parent?.kind === "group" && parent.children?.[row.childIndex]) {
        parent.children[row.childIndex]!.visible = visible;
      }
    } else if (next[row.fullIndex]) {
      next[row.fullIndex]!.visible = visible;
    }
    return next;
  });
}

function handleUngroup(row: DisplayAdminMenuRow) {
  updateMenu((next) => ungroupAdminMenuItem(next, row.fullIndex));
}

function handleDragStart(payload: AdminMenuDragPayload) {
  dragging.value = payload;
}

function handleDragEnd() {
  dragging.value = null;
}

function handleDropTarget(target: AdminMenuDropTarget) {
  const src = dragging.value;
  dragging.value = null;
  if (!src) return;
  updateMenu((next) => {
    const srcIsChild = src.parentFullIndex !== undefined && src.childIndex !== undefined;
    const dstIsChild = target.parentFullIndex !== undefined && target.childIndex !== undefined;

    if (target.position === "inside") {
      return srcIsChild
        ? moveAdminChildToGroup(next, src.parentFullIndex!, src.childIndex!, target.fullIndex)
        : nestAdminItemIntoGroup(next, src.fullIndex, target.fullIndex);
    }

    if (dstIsChild) {
      const insertAt = target.position === "before" ? target.childIndex! : target.childIndex! + 1;
      if (srcIsChild) {
        return src.parentFullIndex === target.parentFullIndex
          ? moveAdminChildItem(next, src.parentFullIndex!, src.childIndex!, insertAt)
          : moveAdminChildToGroup(
              next,
              src.parentFullIndex!,
              src.childIndex!,
              target.parentFullIndex!,
              insertAt,
            );
      }
      return nestAdminItemIntoGroup(next, src.fullIndex, target.parentFullIndex!, insertAt);
    }

    const insertAt = target.position === "before" ? target.fullIndex : target.fullIndex + 1;
    return srcIsChild
      ? extractAdminChildToTopLevel(next, src.parentFullIndex!, src.childIndex!, insertAt)
      : moveAdminTopLevelItem(next, src.fullIndex, insertAt);
  });
}

function handleKeyAction(row: DisplayAdminMenuRow, key: "up" | "down" | "indent" | "outdent") {
  updateMenu((next) => {
    if (row.parentFullIndex !== undefined && row.childIndex !== undefined) {
      if (key === "up")
        return reorderAdminChildByKeyboard(next, row.parentFullIndex, row.childIndex, -1);
      if (key === "down")
        return reorderAdminChildByKeyboard(next, row.parentFullIndex, row.childIndex, 1);
      if (key === "outdent")
        return outdentAdminChildFromGroup(next, row.parentFullIndex, row.childIndex);
      return next;
    }
    if (key === "up") return reorderAdminTopLevelByKeyboard(next, row.fullIndex, -1);
    if (key === "down") return reorderAdminTopLevelByKeyboard(next, row.fullIndex, 1);
    if (key === "indent") return indentAdminItemIntoPreviousGroup(next, row.fullIndex);
    return next;
  });
}

function openCreateGroup() {
  editingGroup.value = null;
  editingIndex.value = null;
  dialogOpen.value = true;
}

function openEditGroup(row: DisplayAdminMenuRow) {
  if (row.item.kind !== "group") return;
  editingGroup.value = {
    ...row.item,
    ...(row.item.labels ? { labels: { ...row.item.labels } } : {}),
    children: row.item.children ? row.item.children.map((c) => ({ ...c })) : [],
  };
  editingIndex.value = row.fullIndex;
  dialogOpen.value = true;
}

function handleDialogSave(saved: AdminMenuGroupItemConfig) {
  updateMenu((next) => {
    if (editingIndex.value !== null && next[editingIndex.value]?.kind === "group") {
      next[editingIndex.value] = saved;
    } else {
      next.push({ ...saved, id: createAdminGroupId(next) });
    }
    return next;
  });
}
</script>

<template>
  <AdminSectionCard
    :title="t('adminSettings.adminMenuSection')"
    :description="t('adminSettings.adminMenuSectionDesc')"
  >
    <template #icon><PanelLeft :size="16" class="menu-muted-icon" /></template>

    <template #actions>
      <RinButton
        v-if="props.form.adminMenu !== null"
        type="button" variant="ghost" size="sm"
        @click="props.form.adminMenu = null"
      >
        <RotateCcw :size="14" />
        <span>{{ t("adminSettings.adminMenuResetDefault") }}</span>
      </RinButton>
      <RinButton
        type="button" variant="secondary" size="sm"
        :disabled="!canAddGroup"
        @click="openCreateGroup"
      >
        <FolderPlus :size="14" />
        <span>{{ t("adminSettings.adminMenuAddGroup") }}</span>
      </RinButton>
    </template>

    <p v-if="displayRows.length === 0" class="rin-text menu-empty" data-size="xs" data-tone="muted">
      {{ t("adminSettings.adminMenuEmpty") }}
    </p>

    <RinColumn v-else :gap="2">
      <p class="rin-text menu-drag-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.adminMenuDragHint") }}
      </p>
      <RinColumn :gap="0" class="menu-list">
        <AdminMenuTreeRow
          v-for="row in displayRows"
          :key="row.item.id"
          :row="row"
          :dragging="dragging"
          @toggle-visible="handleToggleVisible"
          @edit="openEditGroup"
          @ungroup="handleUngroup"
          @drag-start="handleDragStart"
          @drag-end="handleDragEnd"
          @drop-target="handleDropTarget"
          @key-action="handleKeyAction"
        />
      </RinColumn>
    </RinColumn>

    <AdminMenuGroupDialog
      v-model:open="dialogOpen"
      :group="editingGroup"
      :enabled-locales="props.form.enabledLocales"
      :default-locale="props.form.defaultLocale"
      @save="handleDialogSave"
    />
  </AdminSectionCard>
</template>

<style scoped lang="less">
.menu-muted-icon { color: var(--rin-text-muted); flex-shrink: 0; }
.menu-drag-hint { margin: 0; }
.menu-empty {
  margin: 0; padding: 1.25rem 0.75rem; text-align: center;
  border-radius: var(--rin-radius-md); border: 1px dashed var(--rin-border);
}
.menu-list {
  border: 1px solid var(--rin-border); border-radius: var(--rin-radius-md);
  overflow: hidden; background: var(--rin-surface);
}
</style>
