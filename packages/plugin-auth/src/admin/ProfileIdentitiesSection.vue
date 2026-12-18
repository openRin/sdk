<script setup lang="ts">
import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import type { AuthMethodPublicDTO, LinkedIdentityDTO } from "@openrin/contracts";
import { confirmDialog, RinBadge, RinButton, RinColumn, RinRow, toast } from "@openrin/ui";
import { Link2 } from "lucide-vue-next";
import { type Component, computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { fetchAuthIdentities, fetchAuthMethods, unlinkAuthIdentity } from "./api.ts";
import {
  appendRedirectParam,
  formatProviderFallback,
  resolveAuthMethodIcon,
  resolveAuthMethodLabel,
} from "./auth-helpers.ts";

interface AccountRow {
  provider: string;
  label: string;
  icon: Component;
  identity: LinkedIdentityDTO | null;
  linkUrl?: string;
}

const props = defineProps<{
  open: boolean;
}>();

const route = useRoute();
const router = useRouter();
const { t, locale } = useAdminI18n();

const allMethods = ref<AuthMethodPublicDTO[]>([]);
const identities = ref<LinkedIdentityDTO[]>([]);
const hasPassword = ref(true);
const unlinkingProvider = ref<string | null>(null);
let loadSeq = 0;

const currentAdminPath = computed(() => router.resolve(route.fullPath).href || "/admin/");
const linkedCount = computed(() => identities.value.length);
const canUnlink = computed(() => hasPassword.value || linkedCount.value > 1);

const accountRows = computed<AccountRow[]>(() => {
  const methodById = new Map(allMethods.value.map((method) => [method.id, method]));
  const identityByProvider = new Map(identities.value.map((item) => [item.provider, item]));
  const rows: AccountRow[] = [];
  const seen = new Set<string>();

  const linkableMethods = allMethods.value
    .filter((method) => method.supportsLink)
    .sort((a, b) => a.order - b.order);

  for (const method of linkableMethods) {
    seen.add(method.id);
    rows.push({
      provider: method.id,
      label: resolveAuthMethodLabel(method, locale.value),
      icon: resolveAuthMethodIcon(method, Link2),
      identity: identityByProvider.get(method.id) ?? null,
      linkUrl: method.linkUrl,
    });
  }

  for (const identity of identities.value) {
    if (seen.has(identity.provider)) continue;
    const method = methodById.get(identity.provider);
    rows.push({
      provider: identity.provider,
      label: method
        ? resolveAuthMethodLabel(method, locale.value)
        : formatProviderFallback(identity.provider),
      icon: resolveAuthMethodIcon(method, Link2),
      identity,
      linkUrl: method?.supportsLink ? method.linkUrl : undefined,
    });
  }

  return rows;
});

async function loadAccounts() {
  const seq = ++loadSeq;
  const [methodsRes, identitiesRes] = await Promise.all([
    fetchAuthMethods().catch(() => ({ passwordEnabled: true, methods: [] })),
    fetchAuthIdentities().catch(() => ({ hasPassword: true, items: [] })),
  ]);
  if (seq !== loadSeq) return;
  allMethods.value = methodsRes.methods ?? [];
  identities.value = identitiesRes.items ?? [];
  hasPassword.value = identitiesRes.hasPassword;
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      void loadAccounts();
    }
  },
  { immediate: true },
);

async function handleUnlink(row: AccountRow) {
  if (!row.identity || !canUnlink.value || unlinkingProvider.value) return;
  const ok = await confirmDialog({
    title: t("adminProfile.unlinkAccount"),
    description: t("adminProfile.unlinkConfirm", { provider: row.label }),
    confirmLabel: t("adminProfile.unlinkAccount"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;

  unlinkingProvider.value = row.provider;
  try {
    await unlinkAuthIdentity(row.provider);
    identities.value = identities.value.filter((item) => item.provider !== row.provider);
    toast.success(t("adminProfile.unlinkedToast", { provider: row.label }));
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    unlinkingProvider.value = null;
  }
}
</script>

<template>
  <section v-if="accountRows.length > 0" class="profile-identities">
    <RinColumn :gap="3">
      <h3 class="rin-text" data-size="sm" data-weight="semibold">
        {{ t("adminProfile.connectedAccounts") }}
      </h3>

      <RinColumn :gap="2">
        <RinRow
          v-for="row in accountRows"
          :key="row.provider"
          justify="between"
          align="center"
          :gap="3"
          class="profile-identity-row"
        >
          <RinRow :gap="2" align="center" class="profile-identity-meta">
            <component :is="row.icon" :size="16" class="profile-identity-icon" />
            <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">
              {{ row.label }}
            </span>
            <RinBadge :tone="row.identity ? 'success' : 'muted'">
              {{ row.identity ? t("adminProfile.linked") : t("adminProfile.notLinked") }}
            </RinBadge>
          </RinRow>

          <RinButton
            v-if="row.identity"
            type="button"
            variant="ghost"
            size="sm"
            :loading="unlinkingProvider === row.provider"
            :disabled="!canUnlink || unlinkingProvider !== null"
            @click="handleUnlink(row)"
          >
            {{ t("adminProfile.unlinkAccount") }}
          </RinButton>
          <RinButton
            v-else-if="row.linkUrl"
            as="a"
            variant="secondary"
            size="sm"
            :href="appendRedirectParam(row.linkUrl, currentAdminPath)"
          >
            {{ t("adminProfile.linkAccount") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinColumn>
  </section>
</template>

<style scoped lang="less">
.profile-identities {
  padding-top: 1rem;
  border-top: 1px solid var(--rin-border);
}

.profile-identity-row {
  padding: 0.625rem 0.75rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface-muted);
}

.profile-identity-meta {
  min-width: 0;
}

.profile-identity-icon {
  flex-shrink: 0;
  color: var(--rin-text-muted);
}
</style>
