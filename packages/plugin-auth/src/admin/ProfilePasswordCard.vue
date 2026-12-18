<script setup lang="ts">
import { coreApi, setSessionUser, toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinCard, RinColumn, RinGrid, RinInput, RinRow, toast } from "@openrin/ui";
import { Lock } from "lucide-vue-next";
import { ref } from "vue";

const { t } = useAdminI18n();

const editing = ref(false);
const currentPassword = ref("");
const newPassword = ref("");
const saving = ref(false);

function startEdit() {
  currentPassword.value = "";
  newPassword.value = "";
  editing.value = true;
}

function cancelEdit() {
  currentPassword.value = "";
  newPassword.value = "";
  editing.value = false;
}

async function handleSave() {
  if (!newPassword.value) return;
  saving.value = true;
  try {
    const res = await coreApi.updateProfile({
      currentPassword: currentPassword.value || undefined,
      newPassword: newPassword.value,
    });
    setSessionUser(res.user);
    cancelEdit();
    toast.success(t("adminProfile.passwordUpdated"));
  } catch (err) {
    toastApiError(err, t("adminProfile.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <RinCard padding="md">
    <RinColumn :gap="4">
      <h2 class="rin-text profile-sec-title" data-size="sm" data-weight="semibold">
        {{ t("adminProfile.accountSecurity") }}
      </h2>

      <RinRow v-if="!editing" align="center" justify="between" :gap="3" wrap>
        <RinRow align="center" :gap="3" class="profile-sec-info">
          <span class="profile-sec-icon" aria-hidden="true">
            <Lock :size="16" />
          </span>
          <RinColumn :gap="0">
            <span class="rin-text" data-size="sm" data-weight="medium">
              {{ t("adminProfile.loginPassword") }}
            </span>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminProfile.passwordHint") }}
            </span>
          </RinColumn>
        </RinRow>
        <RinButton type="button" variant="secondary" size="sm" @click="startEdit">
          {{ t("adminProfile.changePassword") }}
        </RinButton>
      </RinRow>

      <form v-else @submit.prevent="handleSave">
        <RinColumn :gap="4">
          <RinGrid :cols="2" :gap="3">
            <RinInput
              id="profile-curr-pass"
              v-model="currentPassword"
              type="password"
              :label="t('adminProfile.currentPassword')"
              autocomplete="current-password"
            />
            <RinInput
              id="profile-new-pass"
              v-model="newPassword"
              type="password"
              :label="t('adminProfile.newPasswordOnly')"
              autocomplete="new-password"
              required
            />
          </RinGrid>
          <RinRow :gap="2" justify="end">
            <RinButton
              type="button"
              variant="secondary"
              size="sm"
              :disabled="saving"
              @click="cancelEdit"
            >
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="saving || !newPassword">
              {{ saving ? t("common.saving") : t("common.save") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinColumn>
  </RinCard>
</template>

<style scoped lang="less">
.profile-sec-title {
  margin: 0;
}

.profile-sec-info {
  min-width: 0;
  flex: 1 1 0%;
}

.profile-sec-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2.25rem;
  height: 2.25rem;
  flex-shrink: 0;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface-subtle);
  color: var(--rin-text-muted);
}
</style>
