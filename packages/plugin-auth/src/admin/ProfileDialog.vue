<script setup lang="ts">
import {
  coreApi,
  getAdminSlotItems,
  sessionState,
  setSessionUser,
  toastApiError,
  useAdminI18n,
  useAvatarUpload,
} from "@openrin/admin-runtime";
import { PluginSlot } from "@openrin/admin-ui";
import {
  RinButton,
  RinColumn,
  RinDialog,
  RinGrid,
  RinImageUpload,
  RinInput,
  RinRow,
  toast,
} from "@openrin/ui";
import { computed, ref, watch } from "vue";
import ProfileIdentitiesSection from "./ProfileIdentitiesSection.vue";

const open = defineModel<boolean>("open", { default: false });

const { t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const displayName = ref("");
const email = ref("");
const avatarUrl = ref("");
const currentPassword = ref("");
const newPassword = ref("");
const saving = ref(false);
const hasProfileSlotSections = computed(() => getAdminSlotItems("profile:sections").length > 0);

watch(open, (isOpen) => {
  if (isOpen && sessionState.user) {
    displayName.value = sessionState.user.displayName;
    email.value = sessionState.user.email ?? "";
    avatarUrl.value = sessionState.user.avatarUrl ?? "";
    currentPassword.value = "";
    newPassword.value = "";
  }
});

async function handleSave() {
  saving.value = true;
  try {
    const res = await coreApi.updateProfile({
      displayName: displayName.value.trim(),
      email: email.value.trim() || null,
      avatarUrl: avatarUrl.value.trim() || null,
      currentPassword: newPassword.value ? currentPassword.value : undefined,
      newPassword: newPassword.value || undefined,
    });
    setSessionUser(res.user);
    open.value = false;
    toast.success(t("adminProfile.saved"));
  } catch (err) {
    toastApiError(err, t("adminProfile.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminProfile.title')" size="md">
    <RinColumn :gap="5">
      <form @submit.prevent="handleSave">
        <RinColumn :gap="4">
          <RinImageUpload
            v-model="avatarUrl"
            :upload-fn="uploadAvatar"
            :label="t('adminProfile.avatarUrl')"
            :labels="avatarLabels"
            placeholder="https://... or /blob/..."
            shape="circle"
          />

          <RinGrid :cols="2" :gap="3">
            <RinInput
              id="profile-display-name"
              v-model="displayName"
              :label="t('adminUsers.displayName')"
              required
            />
            <RinInput
              id="profile-email"
              v-model="email"
              type="email"
              :label="t('adminProfile.email')"
              placeholder="name@example.com"
            />
          </RinGrid>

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
              :label="t('adminProfile.newPassword')"
              autocomplete="new-password"
            />
          </RinGrid>

          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="open = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="saving">
              {{ saving ? t("common.saving") : t("common.save") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>

      <ProfileIdentitiesSection :open="open" />

      <RinColumn v-if="hasProfileSlotSections" :gap="4" class="profile-slot-sections">
        <PluginSlot name="profile:sections" :slot-props="{ user: sessionState.user, open }" />
      </RinColumn>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less">
.profile-slot-sections {
  padding-top: 1rem;
  border-top: 1px solid var(--rin-border);
}
</style>
