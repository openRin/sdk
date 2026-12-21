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
import type { RoleDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinGrid,
  RinImage,
  RinImageUpload,
  RinInput,
  RinRow,
  toast,
} from "@openrin/ui";
import { Edit3, Mail } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { fetchAuthRoles, peekAuthRoles } from "./api.ts";
import { FALLBACK_ROLES, resolveRoleIdLabel } from "./auth-helpers.ts";
import ProfileIdentitiesSection from "./ProfileIdentitiesSection.vue";
import ProfilePasswordCard from "./ProfilePasswordCard.vue";

const { t, tryT, locale } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const user = computed(() => sessionState.user);
const roles = ref<RoleDTO[]>(peekAuthRoles()?.items ?? [...FALLBACK_ROLES]);
const roleLabel = computed(() =>
  user.value ? resolveRoleIdLabel(user.value.role, roles.value, locale.value, tryT) : "",
);

const editingBasic = ref(false);
const displayName = ref("");
const email = ref("");
const avatarUrl = ref("");
const savingBasic = ref(false);

const hasProfileSlotSections = computed(() => getAdminSlotItems("profile:sections").length > 0);

watch(
  () => user.value?.id,
  (id) => {
    if (!id) return;
    void fetchAuthRoles()
      .then((res) => {
        if (res.items.length > 0) roles.value = res.items;
      })
      .catch(() => {});
  },
  { immediate: true },
);

function startEditBasic() {
  if (!user.value) return;
  displayName.value = user.value.displayName;
  email.value = user.value.email ?? "";
  avatarUrl.value = user.value.avatarUrl ?? "";
  editingBasic.value = true;
}

function cancelEditBasic() {
  editingBasic.value = false;
}

async function handleSaveBasic() {
  savingBasic.value = true;
  try {
    const res = await coreApi.updateProfile({
      displayName: displayName.value.trim(),
      email: email.value.trim() || null,
      avatarUrl: avatarUrl.value.trim() || null,
    });
    setSessionUser(res.user);
    editingBasic.value = false;
    toast.success(t("adminProfile.saved"));
  } catch (err) {
    toastApiError(err, t("adminProfile.saveFailed"));
  } finally {
    savingBasic.value = false;
  }
}
</script>

<template>
  <RinColumn v-if="user" :gap="5" class="profile-page">
    <RinCard padding="md">
      <RinColumn :gap="4">
        <RinRow align="center" justify="between" :gap="3">
          <h2 class="rin-text profile-card-title" data-size="sm" data-weight="semibold">
            {{ t("adminProfile.basicInfo") }}
          </h2>
          <RinButton
            v-if="!editingBasic"
            type="button"
            variant="secondary"
            size="sm"
            @click="startEditBasic"
          >
            <Edit3 :size="14" />
            <span>{{ t("adminProfile.editProfile") }}</span>
          </RinButton>
        </RinRow>

        <RinRow v-if="!editingBasic" align="center" :gap="4" class="profile-summary">
          <span class="rin-avatar profile-avatar-xl">
            <RinImage v-if="user.avatarUrl" :src="user.avatarUrl" :alt="user.displayName" size="sm" />
            <span v-else>{{ (user.displayName || user.username).slice(0, 1).toUpperCase() }}</span>
          </span>
          <RinColumn :gap="1" class="profile-summary-meta">
            <RinRow align="center" :gap="2" wrap>
              <span class="rin-text" data-size="base" data-weight="semibold">{{ user.displayName }}</span>
              <RinBadge tone="muted">{{ roleLabel }}</RinBadge>
            </RinRow>
            <RinRow align="center" :gap="3" wrap>
              <span class="rin-text" data-size="sm" data-tone="muted">@{{ user.username }}</span>
              <span class="profile-email-chip rin-text" data-size="sm" data-tone="muted">
                <Mail :size="13" />
                <span>{{ user.email || t("adminUsers.noEmail") }}</span>
              </span>
            </RinRow>
          </RinColumn>
        </RinRow>

        <form v-else @submit.prevent="handleSaveBasic">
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
                autocomplete="email"
                :label="t('adminProfile.email')"
                placeholder="name@example.com"
              />
            </RinGrid>
            <RinRow :gap="2" justify="end">
              <RinButton
                type="button"
                variant="secondary"
                size="sm"
                :disabled="savingBasic"
                @click="cancelEditBasic"
              >
                {{ t("common.cancel") }}
              </RinButton>
              <RinButton type="submit" size="sm" :disabled="savingBasic">
                {{ savingBasic ? t("common.saving") : t("common.save") }}
              </RinButton>
            </RinRow>
          </RinColumn>
        </form>
      </RinColumn>
    </RinCard>

    <ProfilePasswordCard />

    <RinCard padding="md">
      <RinColumn :gap="4">
        <ProfileIdentitiesSection :open="true" />
        <RinColumn v-if="hasProfileSlotSections" :gap="4" class="profile-slot-sections">
          <PluginSlot name="profile:sections" :slot-props="{ user, open: true }" />
        </RinColumn>
      </RinColumn>
    </RinCard>
  </RinColumn>
</template>

<style scoped lang="less">
.profile-page {
  width: 100%;
  max-width: 48rem;
}

.profile-card-title {
  margin: 0;
}

.profile-avatar-xl {
  width: 3.5rem;
  height: 3.5rem;
  font-size: 1.125rem;
  border: 1px solid var(--rin-border);
}

.profile-summary-meta {
  min-width: 0;
  flex: 1 1 0%;
}

.profile-email-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
}

.profile-slot-sections {
  padding-top: 1rem;
  border-top: 1px solid var(--rin-border);
}
</style>
