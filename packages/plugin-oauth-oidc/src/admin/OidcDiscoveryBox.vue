<script setup lang="ts">
import { apiRequest, getApiErrorMessage, useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinColumn, RinInput, RinRow } from "@openrin/ui";
import { AlertCircle, CheckCircle2, RefreshCw } from "lucide-vue-next";
import { ref, watch } from "vue";
import type { ProviderDraft } from "./provider-form.ts";

interface OidcDiscoveryResponse {
  ok: true;
  discoveryUrl: string;
  issuer: string | null;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string | null;
  scopesSupported: string[];
  pkceSupported: boolean | null;
}

const props = defineProps<{
  draft: ProviderDraft;
}>();

const { t } = useAdminI18n();

const discovering = ref(false);
const result = ref<OidcDiscoveryResponse | null>(null);
const errorMessage = ref("");

watch(
  () => props.draft.issuerUrl,
  () => {
    if (result.value || errorMessage.value) {
      result.value = null;
      errorMessage.value = "";
    }
  },
);

async function runDiscovery() {
  const issuerUrl = props.draft.issuerUrl.trim();
  if (!issuerUrl || discovering.value) return;

  discovering.value = true;
  result.value = null;
  errorMessage.value = "";

  try {
    const res = await apiRequest<OidcDiscoveryResponse>("/api/v1/admin/oauth-oidc/discover", {
      method: "POST",
      body: JSON.stringify({ issuerUrl }),
    });
    props.draft.authorizationUrl = res.authorizationEndpoint;
    props.draft.tokenUrl = res.tokenEndpoint;
    props.draft.userinfoUrl = res.userinfoEndpoint ?? "";
    if (res.pkceSupported === true) {
      props.draft.usePkce = true;
    }
    if (!props.draft.scopes.trim()) {
      props.draft.scopes = "openid profile email";
    }
    result.value = res;
  } catch (err) {
    errorMessage.value = getApiErrorMessage(err, t("oauthOidc.discoverFailed"));
  } finally {
    discovering.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="2">
    <div class="oidc-discover-row">
      <div class="oidc-discover-input">
        <RinInput
          id="oidc-issuer-primary"
          v-model="props.draft.issuerUrl"
          type="url"
          :label="t('oauthOidc.issuerUrlLabel')"
          :placeholder="t('oauthOidc.issuerUrlPlaceholder')"
        />
      </div>
      <RinButton
        type="button"
        variant="secondary"
        size="sm"
        class="oidc-discover-btn"
        :disabled="discovering || !props.draft.issuerUrl.trim()"
        @click="runDiscovery"
      >
        <RefreshCw :size="14" :class="{ 'oidc-spin': discovering }" />
        <span>{{ discovering ? t("oauthOidc.discovering") : t("oauthOidc.discoverButton") }}</span>
      </RinButton>
    </div>

    <span class="rin-text" data-size="xs" data-tone="muted">
      {{ t("oauthOidc.issuerUrlHint") }}
    </span>

    <div v-if="result" class="oidc-discover-status is-success" role="status">
      <RinColumn :gap="2">
        <RinRow :gap="2" align="center" justify="between" wrap>
          <RinRow :gap="2" align="center">
            <CheckCircle2 :size="14" class="oidc-status-icon" />
            <span class="rin-text" data-size="xs" data-weight="semibold">
              {{ t("oauthOidc.discoverSuccessTitle") }}
            </span>
          </RinRow>
          <RinBadge v-if="result.pkceSupported" tone="success">PKCE S256</RinBadge>
        </RinRow>
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{ t("oauthOidc.discoverSuccessDesc") }}
        </span>
        <dl class="oidc-endpoint-list">
          <div class="oidc-endpoint-item">
            <dt>{{ t("oauthOidc.authorizationUrlLabel") }}</dt>
            <dd>{{ result.authorizationEndpoint }}</dd>
          </div>
          <div class="oidc-endpoint-item">
            <dt>{{ t("oauthOidc.tokenUrlLabel") }}</dt>
            <dd>{{ result.tokenEndpoint }}</dd>
          </div>
          <div v-if="result.userinfoEndpoint" class="oidc-endpoint-item">
            <dt>{{ t("oauthOidc.userinfoShortLabel") }}</dt>
            <dd>{{ result.userinfoEndpoint }}</dd>
          </div>
        </dl>
      </RinColumn>
    </div>

    <div v-else-if="errorMessage" class="oidc-discover-status is-error" role="alert">
      <RinRow :gap="2" align="start">
        <AlertCircle :size="14" class="oidc-status-icon" />
        <RinColumn :gap="1" style="min-width: 0; flex: 1;">
          <span class="rin-text" data-size="xs" data-weight="semibold">
            {{ t("oauthOidc.discoverFailed") }}
          </span>
          <span class="rin-text oidc-error-text" data-size="xs">
            {{ errorMessage }}
          </span>
        </RinColumn>
      </RinRow>
    </div>
  </RinColumn>
</template>

<style scoped lang="less">
.oidc-discover-row {
  display: flex;
  align-items: flex-end;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.oidc-discover-input {
  flex: 1 1 16rem;
  min-width: 0;
}

.oidc-discover-btn {
  flex-shrink: 0;
  height: 2.25rem;
}

.oidc-discover-status {
  padding: 0.75rem 0.875rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);

  &.is-success {
    border-color: color-mix(in srgb, var(--rin-success) 30%, var(--rin-border));
    background: color-mix(in srgb, var(--rin-success) 5%, var(--rin-surface));

    .oidc-status-icon {
      color: var(--rin-success);
    }
  }

  &.is-error {
    border-color: color-mix(in srgb, var(--rin-danger) 30%, var(--rin-border));
    background: color-mix(in srgb, var(--rin-danger) 5%, var(--rin-surface));

    .oidc-status-icon {
      color: var(--rin-danger);
    }
  }
}

.oidc-status-icon {
  flex-shrink: 0;
  margin-top: 0.0625rem;
}

.oidc-error-text {
  color: var(--rin-danger);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.oidc-endpoint-list {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin: 0;
  padding-top: 0.5rem;
  border-top: 1px solid color-mix(in srgb, var(--rin-border) 70%, transparent);
}

.oidc-endpoint-item {
  display: grid;
  grid-template-columns: minmax(6.5rem, auto) minmax(0, 1fr);
  gap: 0.5rem;
  font-size: 0.75rem;
  line-height: 1.4;

  dt {
    color: var(--rin-text-muted);
    font-weight: 500;
  }

  dd {
    margin: 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    color: var(--rin-text);
    overflow-wrap: anywhere;
    word-break: break-all;
  }

  @media (max-width: 520px) {
    grid-template-columns: 1fr;
    gap: 0.125rem;
  }
}

.oidc-spin {
  animation: oidc-spin 0.9s linear infinite;
}

@keyframes oidc-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>
