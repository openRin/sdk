<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinCode,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  toast,
} from "@openrin/ui";
import { computed, ref, watch } from "vue";
import { OAUTH_PRESET_LIST } from "../lib/presets.ts";
import type { AdminGenericOAuthProvider, GenericOAuthPresetId } from "../lib/types.ts";
import OidcDiscoveryBox from "./OidcDiscoveryBox.vue";
import ProviderAdvancedFields from "./ProviderAdvancedFields.vue";
import {
  applyPresetToDraft,
  buildCallbackUrl,
  createDraftFromPreset,
  draftFromProvider,
  PRESET_LABEL_KEYS,
  type ProviderDraft,
  providerFromDraft,
  resolveProviderIcon,
  validateProviderDraft,
  validateProviderId,
} from "./provider-form.ts";

const props = defineProps<{
  open: boolean;
  provider: AdminGenericOAuthProvider | null;
  initialPreset: GenericOAuthPresetId;
  existingIds: ReadonlySet<string>;
  nextOrder: number;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  save: [provider: AdminGenericOAuthProvider, previousId: string | null];
}>();

const { t } = useAdminI18n();
const draft = ref<ProviderDraft>(
  createDraftFromPreset(props.initialPreset, props.existingIds, props.nextOrder),
);
const advancedOpen = ref(false);

const isEditing = computed(() => props.provider !== null);
const dialogTitle = computed(() =>
  isEditing.value ? t("oauthOidc.dialogEditTitle") : t("oauthOidc.dialogCreateTitle"),
);
const callbackUrl = computed(() => buildCallbackUrl(draft.value.id));
const showIssuerInPrimary = computed(() => draft.value.preset === "oidc");

const liveIdError = computed(() => {
  if (!draft.value.id.trim()) return "";
  return validateProviderId(draft.value.id, props.existingIds, props.provider?.id ?? null, t) ?? "";
});

const roleOptions = computed<RinSelectOption[]>(() => [
  { value: "member", label: t("oauthOidc.roleMember") },
  { value: "author", label: t("oauthOidc.roleAuthor") },
  { value: "editor", label: t("oauthOidc.roleEditor") },
  { value: "admin", label: t("oauthOidc.roleAdmin") },
]);

watch(
  () => [props.open, props.provider, props.initialPreset] as const,
  ([isOpen, editingProvider, preset]) => {
    if (!isOpen) return;
    draft.value = editingProvider
      ? draftFromProvider(editingProvider)
      : createDraftFromPreset(preset, props.existingIds, props.nextOrder);
    advancedOpen.value = (editingProvider?.preset ?? preset) === "custom";
  },
  { immediate: true },
);

function selectPreset(presetId: GenericOAuthPresetId) {
  applyPresetToDraft(draft.value, presetId, {
    isEditing: isEditing.value,
    existingIds: props.existingIds,
    nextOrder: props.nextOrder,
  });
  advancedOpen.value = presetId === "custom";
}

function handleApply() {
  const error = validateProviderDraft(
    draft.value,
    props.existingIds,
    props.provider?.id ?? null,
    t,
  );
  if (error) {
    toast.error(error);
    return;
  }
  emit("save", providerFromDraft(draft.value), props.provider?.id ?? null);
  emit("update:open", false);
}
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="dialogTitle"
    :description="t('oauthOidc.dialogDesc')"
    size="lg"
    @update:open="emit('update:open', $event)"
  >
    <RinColumn :gap="4">
      <RinColumn :gap="2">
        <span class="rin-text" data-size="xs" data-weight="medium">
          {{ t("oauthOidc.presetFieldLabel") }}
        </span>
        <div class="oidc-preset-grid">
          <button
            v-for="preset in OAUTH_PRESET_LIST"
            :key="preset.id"
            type="button"
            class="oidc-preset-btn"
            :data-active="draft.preset === preset.id ? 'true' : undefined"
            @click="selectPreset(preset.id)"
          >
            <component :is="resolveProviderIcon(preset.icon)" :size="15" />
            <span>{{ t(PRESET_LABEL_KEYS[preset.id]) }}</span>
          </button>
        </div>
      </RinColumn>

      <RinGrid :cols="2" :gap="3">
        <RinInput
          id="oidc-name"
          v-model="draft.name"
          :label="t('oauthOidc.nameLabel')"
          :placeholder="t('oauthOidc.namePlaceholder')"
          required
        />
        <RinColumn :gap="1">
          <RinInput
            id="oidc-id"
            v-model="draft.id"
            :label="t('oauthOidc.idLabel')"
            :placeholder="t('oauthOidc.idPlaceholder')"
            :error="liveIdError || undefined"
            required
          />
          <span v-if="!liveIdError" class="rin-text" data-size="xs" data-tone="muted">
            {{ t("oauthOidc.idHint") }}
          </span>
        </RinColumn>
      </RinGrid>

      <RinColumn :gap="1" class="oidc-callback-box">
        <span class="rin-text" data-size="xs" data-weight="medium">
          {{ t("oauthOidc.callbackLabel") }}
        </span>
        <RinCode
          variant="row"
          :code="callbackUrl"
          copyable
          :copy-label="t('oauthOidc.copy')"
          :copied-label="t('oauthOidc.copied')"
        />
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{ t("oauthOidc.callbackHint") }}
        </span>
      </RinColumn>

      <OidcDiscoveryBox v-if="showIssuerInPrimary" :draft="draft" />

      <RinGrid :cols="2" :gap="3">
        <RinInput
          id="oidc-client-id"
          v-model="draft.clientId"
          :label="t('oauthOidc.clientIdLabel')"
          :placeholder="t('oauthOidc.clientIdPlaceholder')"
          autocomplete="off"
        />
        <RinColumn :gap="1">
          <RinInput
            id="oidc-client-secret"
            v-model="draft.clientSecret"
            type="password"
            :disabled="draft.clearClientSecret"
            :label="t('oauthOidc.clientSecretLabel')"
            :placeholder="
              draft.hasClientSecret
                ? t('oauthOidc.clientSecretKeepPlaceholder')
                : t('oauthOidc.clientSecretPlaceholder')
            "
            autocomplete="new-password"
          />
          <RinRow v-if="draft.hasClientSecret" align="center" justify="between" :gap="2" wrap>
            <RinBadge tone="success">{{ t("oauthOidc.badgeSecretSet") }}</RinBadge>
            <RinCheckbox
              id="oidc-clear-secret"
              v-model="draft.clearClientSecret"
              :label="t('oauthOidc.clearSecretLabel')"
            />
          </RinRow>
        </RinColumn>
      </RinGrid>

      <RinRow :gap="4" align="center" wrap>
        <RinCheckbox id="oidc-enabled" v-model="draft.enabled" :label="t('oauthOidc.enabledLabel')" />
        <RinCheckbox id="oidc-pkce" v-model="draft.usePkce" :label="t('oauthOidc.usePkceLabel')" />
        <RinCheckbox id="oidc-signup" v-model="draft.allowSignUp" :label="t('oauthOidc.allowSignUpLabel')" />
      </RinRow>

      <RinSelect
        v-if="draft.allowSignUp"
        id="oidc-role"
        :model-value="draft.defaultRole"
        :label="t('oauthOidc.defaultRoleLabel')"
        :options="roleOptions"
        @update:model-value="
          draft.defaultRole = $event as 'member' | 'author' | 'editor' | 'admin'
        "
      />

      <ProviderAdvancedFields v-model:open="advancedOpen" :draft="draft" :hide-issuer="showIssuerInPrimary" />

      <RinRow justify="end" :gap="2" class="oidc-dialog-footer">
        <RinButton type="button" variant="secondary" @click="emit('update:open', false)">{{ t("oauthOidc.cancel") }}</RinButton>
        <RinButton type="button" variant="primary" @click="handleApply">{{ t("oauthOidc.apply") }}</RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less">
.oidc-preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
  gap: 0.5rem;
  @media (max-width: 640px) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.oidc-preset-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.55rem 0.75rem;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface);
  color: var(--rin-text);
  font-size: 0.8125rem;
  font-weight: 500;
  cursor: pointer;
  transition: border-color var(--rin-motion-fast), background-color var(--rin-motion-fast), color var(--rin-motion-fast);
  &:hover { border-color: var(--rin-accent); background: var(--rin-surface-muted); }
  &:focus-visible { outline: 2px solid var(--rin-accent); outline-offset: 2px; }
  &[data-active="true"] { border-color: var(--rin-accent); background: var(--rin-surface-muted); color: var(--rin-accent); box-shadow: inset 0 0 0 1px var(--rin-accent); }
}
.oidc-callback-box {
  padding: 0.75rem;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface-muted);
}
.oidc-dialog-footer {
  padding-top: 0.5rem;
  border-top: 1px solid var(--rin-border);
}
</style>
