<script setup lang="ts">
import {
  ensureSettingsSection,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinColumn,
  RinEmptyState,
  RinRow,
  toast,
} from "@openrin/ui";
import { KeyRound, Plus } from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { OAUTH_PRESET_LIST } from "../lib/presets.ts";
import {
  type AdminGenericOAuthProvider,
  type AdminGenericOAuthSectionState,
  type GenericOAuthPresetId,
  MAX_PROVIDERS,
  OAUTH_OIDC_SECTION_ID,
} from "../lib/types.ts";
import ProviderEditorDialog from "./ProviderEditorDialog.vue";
import ProviderListItem from "./ProviderListItem.vue";
import { cloneAdminProvider, PRESET_LABEL_KEYS, resolveProviderIcon } from "./provider-form.ts";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();

const section = computed(() =>
  ensureSettingsSection<AdminGenericOAuthSectionState>(props.form, OAUTH_OIDC_SECTION_ID, {
    providers: [],
  }),
);

const providers = computed<AdminGenericOAuthProvider[]>(() =>
  Array.isArray(section.value.providers) ? section.value.providers : [],
);

const existingIds = computed(() => new Set(providers.value.map((p) => p.id)));
const activeCount = computed(() => providers.value.filter((p) => p.enabled).length);
const canAddMore = computed(() => providers.value.length < MAX_PROVIDERS);
const nextOrder = computed(() => {
  const maxOrder = providers.value.reduce((acc, p) => Math.max(acc, p.order ?? 20), 10);
  return maxOrder + 10;
});

const dialogOpen = ref(false);
const editingProvider = ref<AdminGenericOAuthProvider | null>(null);
const initialPreset = ref<GenericOAuthPresetId>("github");

function replaceProviders(next: AdminGenericOAuthProvider[]) {
  section.value.providers = next.map((item, idx) => ({
    ...cloneAdminProvider(item),
    order: 20 + idx * 10,
  }));
}

function openCreateDialog(preset: GenericOAuthPresetId = "github") {
  if (!canAddMore.value) {
    toast.error(t("oauthOidc.maxProvidersHint", { max: MAX_PROVIDERS }));
    return;
  }
  editingProvider.value = null;
  initialPreset.value = preset;
  dialogOpen.value = true;
}

function openEditDialog(provider: AdminGenericOAuthProvider) {
  editingProvider.value = cloneAdminProvider(provider);
  initialPreset.value = provider.preset;
  dialogOpen.value = true;
}

function handleDialogSave(saved: AdminGenericOAuthProvider, previousId: string | null) {
  const list = providers.value.map(cloneAdminProvider);
  if (previousId) {
    const idx = list.findIndex((item) => item.id === previousId);
    if (idx !== -1) {
      list[idx] = saved;
      replaceProviders(list);
      return;
    }
  }
  list.push(saved);
  replaceProviders(list);
}

function toggleEnabled(providerId: string, enabled: boolean) {
  const next = providers.value.map((item) =>
    item.id === providerId ? { ...cloneAdminProvider(item), enabled } : cloneAdminProvider(item),
  );
  replaceProviders(next);
}

function moveProvider(index: number, delta: -1 | 1) {
  const target = index + delta;
  if (target < 0 || target >= providers.value.length) return;
  const list = providers.value.map(cloneAdminProvider);
  const [moved] = list.splice(index, 1);
  if (!moved) return;
  list.splice(target, 0, moved);
  replaceProviders(list);
}

async function handleDelete(provider: AdminGenericOAuthProvider) {
  const ok = await confirmDialog({
    title: t("oauthOidc.deleteTitle"),
    description: t("oauthOidc.deleteConfirm", { name: provider.name, id: provider.id }),
    confirmLabel: t("oauthOidc.actionDelete"),
    cancelLabel: t("oauthOidc.cancel"),
    tone: "danger",
  });
  if (!ok) return;
  replaceProviders(providers.value.filter((item) => item.id !== provider.id));
}

function handleSettingsSaved() {
  if (!Array.isArray(section.value.providers)) return;
  let mutated = false;
  const cleaned = section.value.providers.map((item) => {
    const next = cloneAdminProvider(item);
    if (next.clearClientSecret) {
      next.hasClientSecret = false;
      next.clientSecret = "";
      delete next.clearClientSecret;
      mutated = true;
    } else if (next.clientSecret.trim()) {
      next.hasClientSecret = true;
      next.clientSecret = "";
      mutated = true;
    }
    return next;
  });
  if (mutated) {
    section.value.providers = cleaned;
  }
}

onMounted(() => {
  window.addEventListener("rin:settings-saved", handleSettingsSaved);
});

onBeforeUnmount(() => {
  window.removeEventListener("rin:settings-saved", handleSettingsSaved);
});
</script>

<template>
  <AdminSectionCard
    :title="t('oauthOidc.sectionTitle')"
    :description="t('oauthOidc.sectionDesc')"
    :gap="4"
  >
    <template #icon>
      <KeyRound :size="16" />
    </template>

    <template #badges>
      <RinBadge :tone="activeCount > 0 ? 'success' : 'muted'">
        {{
          activeCount > 0
            ? t("oauthOidc.statusActive", { count: activeCount })
            : t("oauthOidc.statusInactive")
        }}
      </RinBadge>
    </template>

    <template #actions>
      <RinButton
        type="button"
        variant="primary"
        size="sm"
        :disabled="!canAddMore"
        @click="openCreateDialog('github')"
      >
        <Plus :size="14" />
        <span>{{ t("oauthOidc.addProvider") }}</span>
      </RinButton>
    </template>

    <RinEmptyState
      v-if="providers.length === 0"
      :icon="KeyRound"
      :title="t('oauthOidc.emptyTitle')"
      :description="t('oauthOidc.emptyDesc')"
    >
      <template #action>
        <RinRow :gap="2" wrap justify="center">
          <RinButton
            v-for="preset in OAUTH_PRESET_LIST"
            :key="preset.id"
            type="button"
            variant="secondary"
            size="sm"
            @click="openCreateDialog(preset.id)"
          >
            <component :is="resolveProviderIcon(preset.icon)" :size="14" />
            <span>{{ t(PRESET_LABEL_KEYS[preset.id]) }}</span>
          </RinButton>
        </RinRow>
      </template>
    </RinEmptyState>

    <RinColumn v-else :gap="2">
      <ProviderListItem
        v-for="(provider, index) in providers"
        :key="provider.id"
        :provider="provider"
        :index="index"
        :total="providers.length"
        @toggle="toggleEnabled(provider.id, $event)"
        @move="moveProvider(index, $event)"
        @edit="openEditDialog(provider)"
        @delete="handleDelete(provider)"
      />

      <span class="rin-text" data-size="xs" data-tone="muted">
        {{ t("oauthOidc.unsavedHint") }}
      </span>
    </RinColumn>

    <ProviderEditorDialog
      v-model:open="dialogOpen"
      :provider="editingProvider"
      :initial-preset="initialPreset"
      :existing-ids="existingIds"
      :next-order="nextOrder"
      @save="handleDialogSave"
    />
  </AdminSectionCard>
</template>
