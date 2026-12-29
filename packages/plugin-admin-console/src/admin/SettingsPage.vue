<script setup lang="ts">
import {
  applySettingsToForm,
  buildSettingsUpdatePayload,
  commitSettingsSecrets,
  coreApi,
  createDefaultSettingsForm,
  ensureAdminPluginMetaLoaded,
  getAdminSlotItems,
  hasSettingsFormChanges,
  recordSettingsBaseline,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminFloatingBar, AdminSkeleton, PluginProvenancePopover } from "@openrin/admin-ui";
import type { AdminSettingsResponse } from "@openrin/contracts";
import { RinButton, RinEmptyState, RinInput, toast } from "@openrin/ui";
import { Search } from "lucide-vue-next";
import {
  type ComponentPublicInstance,
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  groupSettingsSections,
  resolveLastVisibleSectionId,
  resolveQuerySection,
  resolveSettingsSections,
} from "./settings-nav.ts";
import {
  clearSearchHighlights,
  indexSectionElements,
  type SectionDomSearchEntry,
  syncSectionHighlights,
} from "./settings-search.ts";
import { validateSettingsFormControls } from "./settings-validation.ts";

const route = useRoute();
const router = useRouter();
const { t, tryT, tDynamic, locale } = useAdminI18n();

const loading = ref(true);
const saving = ref(false);
const searchQuery = ref("");
const activeSectionId = ref("");
const form = reactive(createDefaultSettingsForm());
const lastSavedSettings = ref<AdminSettingsResponse | null>(null);
const baselineRevision = ref(0);

const sectionContentRefs = new Map<string, HTMLElement>();
const domSearchMap = ref<Record<string, SectionDomSearchEntry>>({});
const formRef = ref<HTMLFormElement | null>(null);
const workspaceRef = ref<HTMLElement | null>(null);

const rawSlots = computed(() => getAdminSlotItems("settings:sections"));
const resolvedSections = computed(() =>
  resolveSettingsSections(rawSlots.value, locale.value, tryT),
);
const isSearching = computed(() => searchQuery.value.trim().length > 0);
const grouped = computed(() =>
  groupSettingsSections(resolvedSections.value, searchQuery.value, domSearchMap.value),
);
const matchingIdSet = computed(() => new Set(grouped.value.matched.map((item) => item.id)));
const lastVisibleSectionId = computed(() =>
  resolveLastVisibleSectionId(
    resolvedSections.value,
    isSearching.value,
    activeSectionId.value,
    matchingIdSet.value,
  ),
);
const hasChanges = computed(() => baselineRevision.value > 0 && hasSettingsFormChanges(form));

function setSectionContentRef(id: string, el: Element | ComponentPublicInstance | null) {
  if (el instanceof HTMLElement) sectionContentRefs.set(id, el);
  else sectionContentRefs.delete(id);
}

function refreshDomSearchIndex() {
  const { map, changed } = indexSectionElements(sectionContentRefs, domSearchMap.value);
  if (changed) domSearchMap.value = map;
}

function scheduleDomIndexRefresh() {
  if (loading.value) return;
  void nextTick().then(() => {
    refreshDomSearchIndex();
    syncSectionHighlights(sectionContentRefs, searchQuery.value, matchingIdSet.value);
  });
}

function syncActiveSection() {
  const ids = resolvedSections.value.map((s) => s.id);
  if (ids.length === 0) return;
  const querySection = resolveQuerySection(route.query.section);
  if (querySection && ids.includes(querySection)) {
    if (activeSectionId.value !== querySection) {
      activeSectionId.value = querySection;
      searchQuery.value = "";
    }
    return;
  }
  if (!activeSectionId.value || !ids.includes(activeSectionId.value)) {
    activeSectionId.value = ids[0]!;
  }
}

watch([resolvedSections, () => route.query.section], syncActiveSection, { immediate: true });
watch(loading, (isLoading) => {
  if (!isLoading) scheduleDomIndexRefresh();
});
watch([locale, resolvedSections], scheduleDomIndexRefresh);
watch(searchQuery, (next) => {
  if (!loading.value && next.trim().length > 0) refreshDomSearchIndex();
});
watch([searchQuery, grouped], () => {
  void nextTick().then(() =>
    syncSectionHighlights(sectionContentRefs, searchQuery.value, matchingIdSet.value),
  );
});

function selectSection(id: string) {
  activeSectionId.value = id;
  if (searchQuery.value) searchQuery.value = "";
  workspaceRef.value?.scrollTo({ top: 0 });
  if (resolveQuerySection(route.query.section) !== id) {
    void router.replace({ query: { ...route.query, section: id } });
  }
}

function isSectionVisible(id: string): boolean {
  return isSearching.value ? matchingIdSet.value.has(id) : activeSectionId.value === id;
}

function captureBaseline() {
  recordSettingsBaseline(form);
  baselineRevision.value += 1;
}

function applySettings(s: AdminSettingsResponse) {
  lastSavedSettings.value = s;
  applySettingsToForm(form, s);
  captureBaseline();
  if (!loading.value) {
    void nextTick().then(() => {
      refreshDomSearchIndex();
      syncSectionHighlights(sectionContentRefs, searchQuery.value, matchingIdSet.value);
    });
  }
}

const cachedSettings = coreApi.peekAdminSettings();
if (cachedSettings) {
  applySettings(cachedSettings);
  loading.value = false;
}

onMounted(async () => {
  void ensureAdminPluginMetaLoaded();
  scheduleDomIndexRefresh();
  try {
    const s = await coreApi.getAdminSettings();
    if (!hasChanges.value) applySettings(s);
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    loading.value = false;
    scheduleDomIndexRefresh();
  }
});

onBeforeUnmount(() => {
  for (const el of sectionContentRefs.values()) clearSearchHighlights(el);
  sectionContentRefs.clear();
});

function handleReset() {
  if (lastSavedSettings.value) applySettings(lastSavedSettings.value);
}

async function handleSave() {
  if (saving.value) return;
  saving.value = true;
  try {
    const valid = await validateSettingsFormControls({
      formEl: formRef.value,
      isSectionVisible,
      revealSection: async (sectionId) => {
        selectSection(sectionId);
        await nextTick();
      },
      onHiddenInvalid: (message) => toast.error(message),
      fallbackMessage: t("adminSettings.saveFailed"),
    });
    if (!valid) return;

    await coreApi.updateSiteSettings(buildSettingsUpdatePayload(form));
    commitSettingsSecrets(form);
    lastSavedSettings.value = coreApi.peekAdminSettings() ?? lastSavedSettings.value;
    captureBaseline();
    await nextTick();
    window.dispatchEvent(new CustomEvent("rin:settings-saved"));
    toast.success(t("adminSettings.saved"));
  } catch (err) {
    toastApiError(err, t("adminSettings.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="settings-page">
    <div v-if="loading" class="settings-skeleton-wrap"><AdminSkeleton variant="form" /></div>
    <form v-else ref="formRef" class="admin-settings-form" novalidate @submit.prevent="handleSave">
      <div class="settings-layout">
        <aside class="settings-sidebar" :aria-label="t('admin.settings')">
          <div class="settings-sidebar-inner">
            <div class="settings-sidebar-search">
              <RinInput
                v-model="searchQuery"
                type="search"
                size="sm"
                :placeholder="t('adminSettings.searchPlaceholder')"
                :aria-label="t('adminSettings.searchPlaceholder')"
                :clear-label="t('adminModules.clearSearch')"
              />
            </div>

            <nav v-if="grouped.groups.length > 0" class="settings-nav-groups">
              <div
                v-for="(group, groupIdx) in grouped.groups"
                :key="group.group"
                class="settings-nav-group"
                :data-plugin-group="group.group === 'extensions' && groupIdx > 0 ? 'true' : undefined"
              >
                <span class="settings-nav-group-label">{{ tDynamic(group.titleKey) }}</span>
                <button
                  v-for="item in group.items"
                  :key="item.id"
                  type="button"
                  class="settings-nav-item"
                  :data-active="!isSearching && activeSectionId === item.id ? 'true' : undefined"
                  @click="selectSection(item.id)"
                >
                  <span class="settings-nav-item-label">{{ item.title }}</span>
                </button>
              </div>
            </nav>

            <nav v-if="grouped.matched.length > 0" class="settings-mobile-pills">
              <button
                v-for="item in grouped.matched"
                :key="item.id"
                type="button"
                class="settings-mobile-pill"
                :data-active="!isSearching && activeSectionId === item.id ? 'true' : undefined"
                @click="selectSection(item.id)"
              >
                {{ item.title }}
              </button>
            </nav>
          </div>
        </aside>

        <div ref="workspaceRef" class="settings-workspace" :data-has-bar="hasChanges || saving ? 'true' : undefined">
          <div
            v-for="section in resolvedSections"
            :key="section.id"
            v-show="isSectionVisible(section.id)"
            :data-section-id="section.id"
            class="settings-section-host"
            :data-has-divider="isSearching && section.id !== lastVisibleSectionId ? 'true' : undefined"
          >
            <div :ref="(el) => setSectionContentRef(section.id, el)" class="settings-section-content">
              <component :is="section.slot.component" :form="form" />
            </div>
            <footer v-if="section.pluginId" class="settings-section-footer">
              <PluginProvenancePopover :plugin-id="section.pluginId" variant="inline" :size="12" align="end" />
            </footer>
          </div>

          <div v-if="isSearching && grouped.matched.length === 0" class="settings-search-empty">
            <RinEmptyState
              :icon="Search"
              :title="t('adminSettings.searchEmptyTitle')"
              :description="t('adminSettings.searchEmptyDesc', { query: searchQuery.trim() })"
            >
              <template #action>
                <RinButton type="button" size="sm" variant="secondary" @click="searchQuery = ''">
                  {{ t("adminModules.clearSearch") }}
                </RinButton>
              </template>
            </RinEmptyState>
          </div>
        </div>
      </div>

      <AdminFloatingBar :open="hasChanges || saving" :label="t('adminSettings.unsavedNotice')">
        <template #actions>
          <RinButton type="button" variant="secondary" size="sm" :disabled="saving" @click="handleReset">
            {{ t("adminSettings.resetChanges") }}
          </RinButton>
          <RinButton type="submit" size="sm" :disabled="saving">
            {{ saving ? t("common.saving") : t("adminSettings.saveButton") }}
          </RinButton>
        </template>
      </AdminFloatingBar>
    </form>
  </div>
</template>

<style src="./settings-page.less" scoped lang="less" />
