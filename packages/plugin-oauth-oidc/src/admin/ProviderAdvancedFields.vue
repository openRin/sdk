<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinColumn, RinGrid, RinInput, RinSelect, type RinSelectOption } from "@openrin/ui";
import { ChevronDown, ChevronRight } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { PROVIDER_ICON_OPTIONS } from "../lib/presets.ts";
import type { ProviderDraft } from "./provider-form.ts";

const props = defineProps<{
  draft: ProviderDraft;
  open: boolean;
  hideIssuer: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const { t } = useAdminI18n();
const claimsOpen = ref(false);

function hasCustomClaims(draft: ProviderDraft): boolean {
  return Boolean(
    draft.claimIdField.trim() ||
      draft.claimUsernameField.trim() ||
      draft.claimDisplayNameField.trim() ||
      draft.claimEmailField.trim() ||
      draft.claimAvatarField.trim(),
  );
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      claimsOpen.value = hasCustomClaims(props.draft);
    }
  },
  { immediate: true },
);

const tokenAuthOptions = computed<RinSelectOption[]>(() => [
  { value: "client_secret_post", label: t("oauthOidc.tokenAuthPost") },
  { value: "client_secret_basic", label: t("oauthOidc.tokenAuthBasic") },
]);

const iconOptions = computed<RinSelectOption[]>(() =>
  PROVIDER_ICON_OPTIONS.map((icon) => ({ value: icon, label: icon })),
);
</script>

<template>
  <div class="oidc-advanced-wrap">
    <button
      type="button"
      class="oidc-advanced-toggle"
      :aria-expanded="props.open"
      @click="emit('update:open', !props.open)"
    >
      <ChevronDown v-if="props.open" :size="15" />
      <ChevronRight v-else :size="15" />
      <span class="rin-text" data-size="sm" data-weight="medium">
        {{ t("oauthOidc.advancedToggle") }}
      </span>
    </button>

    <RinColumn v-if="props.open" :gap="3" class="oidc-advanced-body">
      <span class="rin-text" data-size="xs" data-tone="muted">
        {{ t("oauthOidc.advancedHint") }}
      </span>

      <RinInput
        v-if="!props.hideIssuer"
        id="oidc-issuer-adv"
        v-model="props.draft.issuerUrl"
        type="url"
        :label="t('oauthOidc.issuerUrlLabel')"
        :placeholder="t('oauthOidc.issuerUrlPlaceholder')"
      />

      <RinGrid :cols="2" :gap="3">
        <RinInput
          id="oidc-auth-url"
          v-model="props.draft.authorizationUrl"
          type="url"
          :label="t('oauthOidc.authorizationUrlLabel')"
          placeholder="https://idp.example.com/oauth2/authorize"
        />
        <RinInput
          id="oidc-token-url"
          v-model="props.draft.tokenUrl"
          type="url"
          :label="t('oauthOidc.tokenUrlLabel')"
          placeholder="https://idp.example.com/oauth2/token"
        />
      </RinGrid>

      <RinInput
        id="oidc-userinfo-url"
        v-model="props.draft.userinfoUrl"
        type="url"
        :label="t('oauthOidc.userinfoUrlLabel')"
        placeholder="https://idp.example.com/oauth2/userinfo"
      />

      <RinGrid :cols="3" :gap="3">
        <RinInput
          id="oidc-scopes"
          v-model="props.draft.scopes"
          :label="t('oauthOidc.scopesLabel')"
          :placeholder="t('oauthOidc.scopesPlaceholder')"
        />
        <RinSelect
          id="oidc-auth-method"
          :model-value="props.draft.tokenAuthMethod"
          :label="t('oauthOidc.tokenAuthMethodLabel')"
          :options="tokenAuthOptions"
          @update:model-value="
            props.draft.tokenAuthMethod = $event as 'client_secret_post' | 'client_secret_basic'
          "
        />
        <RinSelect
          id="oidc-icon"
          v-model="props.draft.icon"
          :label="t('oauthOidc.iconLabel')"
          :options="iconOptions"
        />
      </RinGrid>

      <div class="oidc-claims-wrap">
        <button
          type="button"
          class="oidc-claims-toggle"
          :aria-expanded="claimsOpen"
          @click="claimsOpen = !claimsOpen"
        >
          <ChevronDown v-if="claimsOpen" :size="14" />
          <ChevronRight v-else :size="14" />
          <span class="rin-text" data-size="xs" data-weight="medium">
            {{ t("oauthOidc.claimMappingHeading") }}
          </span>
        </button>

        <RinColumn v-if="claimsOpen" :gap="2" class="oidc-claims-body">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("oauthOidc.claimMappingHint") }}
          </span>
          <RinGrid :cols="2" :gap="3">
            <RinInput
              id="oidc-claim-id"
              v-model="props.draft.claimIdField"
              :label="t('oauthOidc.claimIdLabel')"
              placeholder="sub"
            />
            <RinInput
              id="oidc-claim-user"
              v-model="props.draft.claimUsernameField"
              :label="t('oauthOidc.claimUsernameLabel')"
              placeholder="preferred_username"
            />
            <RinInput
              id="oidc-claim-name"
              v-model="props.draft.claimDisplayNameField"
              :label="t('oauthOidc.claimDisplayNameLabel')"
              placeholder="name"
            />
            <RinInput
              id="oidc-claim-email"
              v-model="props.draft.claimEmailField"
              :label="t('oauthOidc.claimEmailLabel')"
              placeholder="email"
            />
            <RinInput
              id="oidc-claim-avatar"
              v-model="props.draft.claimAvatarField"
              :label="t('oauthOidc.claimAvatarLabel')"
              placeholder="picture"
            />
          </RinGrid>
        </RinColumn>
      </div>
    </RinColumn>
  </div>
</template>

<style scoped lang="less">
.oidc-advanced-wrap,
.oidc-claims-wrap {
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface);
  overflow: hidden;
}

.oidc-advanced-toggle,
.oidc-claims-toggle {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--rin-text);
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--rin-surface-muted);
  }

  &:focus-visible {
    outline: 2px solid var(--rin-accent);
    outline-offset: -2px;
  }
}

.oidc-advanced-toggle {
  padding: 0.65rem 0.85rem;
}

.oidc-claims-toggle {
  padding: 0.5rem 0.75rem;
  color: var(--rin-text-muted);

  &:hover {
    color: var(--rin-text);
  }
}

.oidc-advanced-body {
  padding: 0.85rem;
  border-top: 1px solid var(--rin-border);
}

.oidc-claims-body {
  padding: 0.75rem;
  border-top: 1px solid var(--rin-border);
}
</style>
