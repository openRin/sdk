<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinCheckbox, RinCode, RinRow } from "@openrin/ui";
import { ArrowDown, ArrowUp, Pencil, Trash2 } from "lucide-vue-next";
import { computed } from "vue";
import { type AdminGenericOAuthProvider, allowsPublicPkceClient } from "../lib/types.ts";
import { buildCallbackUrl, resolveProviderIcon } from "./provider-form.ts";

const props = defineProps<{
  provider: AdminGenericOAuthProvider;
  index: number;
  total: number;
}>();

const emit = defineEmits<{
  toggle: [enabled: boolean];
  move: [delta: -1 | 1];
  edit: [];
  delete: [];
}>();

const { t } = useAdminI18n();

const needsSecret = computed(() => {
  if (allowsPublicPkceClient(props.provider)) return false;
  return !props.provider.hasClientSecret && !props.provider.clientSecret.trim();
});

const callbackUrl = computed(() => buildCallbackUrl(props.provider.id));
</script>

<template>
  <div class="oidc-provider-row" :data-disabled="!props.provider.enabled ? 'true' : undefined">
    <RinRow justify="between" align="center" :gap="3" wrap>
      <RinRow align="center" :gap="2" class="oidc-provider-main">
        <component
          :is="resolveProviderIcon(props.provider.icon || props.provider.preset)"
          :size="16"
          class="oidc-provider-icon"
        />
        <span class="rin-text" data-size="sm" data-weight="semibold">
          {{ props.provider.name }}
        </span>
        <RinCode :code="props.provider.id" variant="chip" />
        <RinBadge :tone="props.provider.enabled ? 'success' : 'muted'">
          {{
            props.provider.enabled
              ? t("oauthOidc.badgeEnabled")
              : t("oauthOidc.badgeDisabled")
          }}
        </RinBadge>
        <RinBadge v-if="needsSecret" tone="warning">
          {{ t("oauthOidc.badgeNeedsSecret") }}
        </RinBadge>
        <RinBadge v-else-if="props.provider.hasClientSecret" tone="muted">
          {{ t("oauthOidc.badgeSecretSet") }}
        </RinBadge>
        <RinBadge v-if="props.provider.usePkce" tone="muted">
          {{ t("oauthOidc.badgePkce") }}
        </RinBadge>
        <RinBadge v-if="props.provider.allowSignUp" tone="accent">
          {{ t("oauthOidc.badgeSignUp") }}
        </RinBadge>
      </RinRow>

      <RinRow align="center" :gap="2">
        <RinCheckbox
          :id="`oidc-toggle-${props.provider.id}`"
          :model-value="props.provider.enabled"
          :label="t('oauthOidc.badgeEnabled')"
          @update:model-value="emit('toggle', $event)"
        />
        <RinRow align="center" :gap="1">
          <RinButton
            v-if="props.total > 1"
            type="button"
            variant="ghost"
            size="sm"
            :disabled="props.index === 0"
            :aria-label="t('oauthOidc.actionMoveUp')"
            @click="emit('move', -1)"
          >
            <ArrowUp :size="14" />
          </RinButton>
          <RinButton
            v-if="props.total > 1"
            type="button"
            variant="ghost"
            size="sm"
            :disabled="props.index === props.total - 1"
            :aria-label="t('oauthOidc.actionMoveDown')"
            @click="emit('move', 1)"
          >
            <ArrowDown :size="14" />
          </RinButton>
          <RinButton type="button" variant="secondary" size="sm" @click="emit('edit')">
            <Pencil :size="13" />
            <span>{{ t("oauthOidc.actionEdit") }}</span>
          </RinButton>
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            class="oidc-delete-btn"
            :aria-label="t('oauthOidc.actionDelete')"
            @click="emit('delete')"
          >
            <Trash2 :size="14" />
          </RinButton>
        </RinRow>
      </RinRow>
    </RinRow>

    <div class="oidc-provider-callback">
      <RinCode
        variant="row"
        :code="callbackUrl"
        copyable
        :copy-label="t('oauthOidc.copy')"
        :copied-label="t('oauthOidc.copied')"
      />
    </div>
  </div>
</template>

<style scoped lang="less">
.oidc-provider-row {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0.8rem 0.9rem;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface);
  transition: opacity var(--rin-motion-fast);

  &[data-disabled="true"] {
    opacity: 0.78;
  }
}

.oidc-provider-main {
  min-width: 0;
  flex-wrap: wrap;
}

.oidc-provider-icon {
  flex-shrink: 0;
  color: var(--rin-text-muted);
}

.oidc-provider-callback {
  padding-top: 0.45rem;
  border-top: 1px solid var(--rin-border);
}

.oidc-delete-btn:hover {
  color: var(--rin-danger, #dc2626);
}
</style>
