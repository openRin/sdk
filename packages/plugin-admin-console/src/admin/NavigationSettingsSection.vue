<script setup lang="ts">
import { type SettingsFormState, useAdminI18n } from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import type { BuiltinNavItemDTO, SiteNavItemConfig } from "@openrin/contracts";
import { RinBadge, RinButton, RinCheckbox, RinColumn, RinRow } from "@openrin/ui";
import {
  ArrowDown,
  ArrowUp,
  Compass,
  ExternalLink,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-vue-next";
import { computed, ref } from "vue";
import NavItemDialog from "./NavItemDialog.vue";
import {
  buildDisplayNavRows,
  buildFullNavConfigList,
  createCustomNavId,
  type DisplayNavRow,
  MAX_NAV_ITEMS,
} from "./nav-helpers.ts";

const props = defineProps<{ form: SettingsFormState }>();
const { locale, t } = useAdminI18n();

const dialogOpen = ref(false);
const editingItem = ref<SiteNavItemConfig | null>(null);
const editingBuiltin = ref<BuiltinNavItemDTO | null>(null);
const editingFullIndex = ref<number | null>(null);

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
const hasCustomItems = computed(() => displayRows.value.some((r) => r.item.kind === "custom"));
const canAddLink = computed(() => fullList.value.length < MAX_NAV_ITEMS);

function mutateNav(fn: (next: SiteNavItemConfig[]) => void) {
  const next = buildFullNavConfigList(props.form.navigation, props.form.builtinNavItems);
  fn(next);
  props.form.navigation = next;
}

function handleToggleVisible(row: DisplayNavRow, visible: boolean) {
  mutateNav((next) => {
    const target = next[row.fullIndex];
    if (target) target.visible = visible;
  });
}

function handleMove(displayIndex: number, delta: -1 | 1) {
  const rows = displayRows.value;
  const fromFull = rows[displayIndex]?.fullIndex;
  const toFull = rows[displayIndex + delta]?.fullIndex;
  if (fromFull === undefined || toFull === undefined) return;
  mutateNav((next) => {
    const a = next[fromFull];
    const b = next[toFull];
    if (!a || !b) return;
    next[fromFull] = b;
    next[toFull] = a;
  });
}

function handleDelete(row: DisplayNavRow) {
  if (row.item.kind !== "custom") return;
  mutateNav((next) => next.splice(row.fullIndex, 1));
}

function openAddDialog() {
  editingItem.value = null;
  editingBuiltin.value = null;
  editingFullIndex.value = null;
  dialogOpen.value = true;
}

function openEditDialog(row: DisplayNavRow) {
  editingItem.value = {
    ...row.item,
    ...(row.item.labels ? { labels: { ...row.item.labels } } : {}),
  };
  editingBuiltin.value = row.builtin;
  editingFullIndex.value = row.fullIndex;
  dialogOpen.value = true;
}

function handleDialogSave(saved: SiteNavItemConfig) {
  mutateNav((next) => {
    if (editingFullIndex.value !== null && next[editingFullIndex.value]) {
      next[editingFullIndex.value] = saved;
    } else {
      next.push({ ...saved, id: saved.id || createCustomNavId(next) });
    }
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
        type="button"
        variant="ghost"
        size="sm"
        @click="props.form.navigation = null"
      >
        <RotateCcw :size="14" />
        <span>{{ t("adminSettings.navResetDefault") }}</span>
      </RinButton>
      <RinButton
        type="button"
        variant="secondary"
        size="sm"
        :disabled="!canAddLink"
        @click="openAddDialog"
      >
        <Plus :size="14" />
        <span>{{ t("adminSettings.navAddLink") }}</span>
      </RinButton>
    </template>

    <p v-if="displayRows.length === 0" class="rin-text nav-empty" data-size="xs" data-tone="muted">
      {{ t("adminSettings.navEmpty") }}
    </p>

    <RinColumn v-else :gap="0" class="nav-list">
      <RinRow
        v-for="(row, idx) in displayRows"
        :key="row.item.id"
        align="center"
        justify="between"
        :gap="3"
        class="nav-row"
        :data-hidden="row.item.visible ? undefined : 'true'"
      >
        <RinRow align="center" :gap="3" class="nav-row-main">
          <RinCheckbox
            :model-value="row.item.visible"
            :aria-label="`${t('adminSettings.navVisibleLabel')}: ${row.displayLabel}`"
            @update:model-value="handleToggleVisible(row, $event)"
          />
          <RinColumn :gap="0" class="nav-row-info">
            <RinRow align="center" :gap="2" wrap>
              <span v-if="row.iconPreviewSrc" class="nav-row-icon" aria-hidden="true">
                <img :src="row.iconPreviewSrc" alt="" class="nav-row-icon-img" />
              </span>
              <span class="rin-text nav-truncate" data-size="sm" data-weight="medium">
                {{ row.displayLabel }}
              </span>
              <RinBadge :tone="row.item.kind === 'builtin' ? 'muted' : 'accent'">
                {{
                  row.item.kind === "builtin"
                    ? t("adminSettings.navBuiltinBadge")
                    : t("adminSettings.navCustomBadge")
                }}
              </RinBadge>
              <ExternalLink
                v-if="row.item.external"
                :size="12"
                class="nav-muted-icon"
                aria-hidden="true"
              />
            </RinRow>
            <span class="nav-row-path nav-truncate" :title="row.pathText">{{ row.pathText }}</span>
          </RinColumn>
        </RinRow>

        <RinRow align="center" :gap="1" class="nav-row-actions">
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            class="nav-icon-btn"
            :disabled="idx === 0"
            :aria-label="t('adminSettings.navMoveUp')"
            :title="t('adminSettings.navMoveUp')"
            @click="handleMove(idx, -1)"
          >
            <ArrowUp :size="14" />
          </RinButton>
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            class="nav-icon-btn"
            :disabled="idx === displayRows.length - 1"
            :aria-label="t('adminSettings.navMoveDown')"
            :title="t('adminSettings.navMoveDown')"
            @click="handleMove(idx, 1)"
          >
            <ArrowDown :size="14" />
          </RinButton>
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            class="nav-icon-btn"
            :aria-label="t('common.edit')"
            :title="t('common.edit')"
            @click="openEditDialog(row)"
          >
            <Pencil :size="14" />
          </RinButton>
          <RinButton
            v-if="row.item.kind === 'custom'"
            type="button"
            variant="ghost"
            size="sm"
            class="nav-icon-btn nav-icon-btn--danger"
            :aria-label="t('common.delete')"
            :title="t('common.delete')"
            @click="handleDelete(row)"
          >
            <Trash2 :size="14" />
          </RinButton>
          <span v-else-if="hasCustomItems" class="nav-icon-spacer" aria-hidden="true" />
        </RinRow>
      </RinRow>
    </RinColumn>

    <NavItemDialog
      v-model:open="dialogOpen"
      :item="editingItem"
      :builtin="editingBuiltin"
      :enabled-locales="props.form.enabledLocales"
      :default-locale="props.form.defaultLocale"
      @save="handleDialogSave"
    />
  </AdminSectionCard>
</template>

<style scoped lang="less">
.nav-muted-icon { color: var(--rin-text-muted); flex-shrink: 0; }
.nav-empty {
  margin: 0; padding: 1.25rem 0.75rem; text-align: center;
  border-radius: var(--rin-radius-md); border: 1px dashed var(--rin-border);
}
.nav-list {
  border: 1px solid var(--rin-border); border-radius: var(--rin-radius-md);
  overflow: hidden; background: var(--rin-surface);
}
.nav-row {
  padding: 0.625rem 0.75rem; border-bottom: 1px solid var(--rin-border);
  transition: background var(--rin-motion-fast), opacity var(--rin-motion-fast);
  &:last-child { border-bottom: none; }
  &:hover { background: color-mix(in srgb, var(--rin-surface-muted) 55%, transparent); }
  &[data-hidden="true"] .nav-row-info { opacity: 0.55; }
}
.nav-row-main, .nav-row-info { flex: 1 1 auto; min-width: 0; }
.nav-row-icon {
  display: inline-flex; align-items: center; justify-content: center;
  width: 1.25rem; height: 1.25rem; padding: 0.125rem; flex-shrink: 0;
  border-radius: var(--rin-radius-sm); border: 1px solid var(--rin-border); background: #f4f4f5;
}
.nav-row-icon-img { width: 100%; height: 100%; display: block; object-fit: contain; }
.nav-truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav-row-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.75rem; color: var(--rin-text-muted);
}
.nav-row-actions { flex-shrink: 0; }
.nav-icon-btn { width: 1.875rem; min-width: 1.875rem; height: 1.875rem; padding: 0; }
.nav-icon-btn--danger:hover:not(:disabled) { color: var(--rin-danger); }
.nav-icon-spacer { display: inline-block; width: 1.875rem; height: 1.875rem; }
</style>
