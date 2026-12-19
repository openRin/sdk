<script setup lang="ts">
import { clearSession, coreApi, sessionState, useAdminI18n } from "@openrin/admin-runtime";
import type { RoleDTO } from "@openrin/contracts";
import {
  confirmDialog,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinImage,
} from "@openrin/ui";
import { LogOut, Pencil } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { fetchAuthRoles, peekAuthRoles } from "./api.ts";
import { FALLBACK_ROLES, resolveRoleIdLabel } from "./auth-helpers.ts";

const props = withDefaults(
  defineProps<{
    closeMobileNav?: () => void;
  }>(),
  {
    closeMobileNav: () => {},
  },
);

const route = useRoute();
const router = useRouter();
const { t, tryT, locale } = useAdminI18n();

const user = computed(() => sessionState.user);
const isProfileActive = computed(() => route.path === "/profile");
const roles = ref<RoleDTO[]>(peekAuthRoles()?.items ?? [...FALLBACK_ROLES]);
const roleLabel = computed(() =>
  user.value ? resolveRoleIdLabel(user.value.role, roles.value, locale.value, tryT) : "",
);

const BUILTIN_ROLE_IDS = new Set<string>(FALLBACK_ROLES.map((r) => r.id));

watch(
  () => [user.value?.id, user.value?.role] as const,
  ([id, role]) => {
    if (!id || !role || BUILTIN_ROLE_IDS.has(role)) return;
    void fetchAuthRoles()
      .then((res) => {
        if (res.items.length > 0) {
          roles.value = res.items;
        }
      })
      .catch(() => {
        // Keep builtin fallback roles
      });
  },
  { immediate: true },
);

function openProfile() {
  props.closeMobileNav();
  void router.push("/profile");
}

async function handleLogout() {
  const ok = await confirmDialog({
    title: t("adminConfirm.signOutTitle"),
    description: t("adminConfirm.signOutDesc"),
    confirmLabel: t("auth.signOut"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;
  await coreApi.logout();
  clearSession();
  await router.replace("/login");
}

const userMenuItems = computed<RinDropdownMenuItem[]>(() => [
  {
    id: "profile",
    label: t("adminProfile.title"),
    icon: Pencil,
    onSelect: openProfile,
  },
  {
    id: "logout",
    label: t("auth.signOut"),
    icon: LogOut,
    tone: "danger",
    onSelect: () => {
      void handleLogout();
    },
  },
]);
</script>

<template>
  <template v-if="user">
    <div class="admin-sidebar-footer">
      <button
        type="button"
        class="admin-profile-trigger"
        :data-active="isProfileActive ? 'true' : undefined"
        :title="t('adminProfile.title')"
        @click="openProfile"
      >
        <span class="rin-avatar" data-size="sm">
          <RinImage v-if="user.avatarUrl" :src="user.avatarUrl" :alt="user.displayName" size="xs" />
          <span v-else>{{ (user.displayName || user.username).slice(0, 1).toUpperCase() }}</span>
        </span>
        <RinColumn :gap="0" class="admin-user-meta">
          <span class="rin-text" data-size="xs" data-weight="medium" data-truncate="true">{{ user.displayName }}</span>
          <span class="rin-text" data-size="xs" data-tone="muted" data-truncate="true">@{{ user.username }} · {{ roleLabel }}</span>
        </RinColumn>
      </button>
      <RinDropdownMenu :items="userMenuItems" align="end" :aria-label="t('common.moreActions')" />
    </div>
  </template>
</template>
