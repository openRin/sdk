<script setup lang="ts">
import { formatIsoDate } from "@openrin/admin-runtime";
import { AdminListState, AdminPagination } from "@openrin/admin-ui";
import type { Role } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  RinGrid,
  RinImage,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSelect,
} from "@openrin/ui";
import { Pencil, UserPlus } from "lucide-vue-next";
import { USERS_PAGE_SIZE, useUsersPage } from "./use-users-page.ts";

const {
  t,
  uploadAvatar,
  avatarLabels,
  users,
  page,
  total,
  goToPage,
  loading,
  hasLoaded,
  dialogOpen,
  editDialogOpen,
  editDisplayName,
  editEmail,
  editAvatarUrl,
  editPassword,
  editRole,
  savingEdit,
  newUsername,
  newDisplayName,
  newPassword,
  newRole,
  creating,
  roleOptions,
  getRoleOptionsFor,
  getRoleDescription,
  openEditUser,
  handleSaveEdit,
  handleCreateUser,
  handleRoleChange,
  handleStatusToggle,
  getUserMenuItems,
} = useUsersPage();
</script>

<template>
  <RinColumn :gap="6">
    <RinRow justify="end">
      <RinButton size="sm" @click="dialogOpen = true">
        <UserPlus :size="14" />
        <span>{{ t("adminUsers.createHeading") }}</span>
      </RinButton>
    </RinRow>

    <RinDialog v-model:open="dialogOpen" :title="t('adminUsers.createHeading')" size="md">
      <form @submit.prevent="handleCreateUser">
        <RinColumn :gap="3">
          <RinGrid :cols="2" :gap="3">
            <RinInput id="new-user" v-model="newUsername" :label="t('adminUsers.username')" required />
            <RinInput id="new-display" v-model="newDisplayName" :label="t('adminUsers.displayName')" />
          </RinGrid>
          <RinGrid :cols="2" :gap="3">
            <RinInput id="new-pass" v-model="newPassword" type="password" autocomplete="new-password" :label="t('adminUsers.password')" required />
            <div class="rin-field">
              <label for="new-role" class="rin-field-label">{{ t("adminUsers.role") }}</label>
              <RinSelect
                id="new-role"
                :model-value="newRole"
                :options="roleOptions"
                @update:model-value="newRole = $event as Role"
              />
            </div>
          </RinGrid>
          <p
            v-if="getRoleDescription(newRole)"
            class="rin-text"
            data-size="xs"
            data-tone="muted"
            style="margin: 0; line-height: 1.5"
          >
            {{ getRoleDescription(newRole) }}
          </p>
          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="dialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="creating">{{ t("common.add") }}</RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>

    <RinDialog v-model:open="editDialogOpen" :title="t('adminUsers.editHeading')" size="md">
      <form @submit.prevent="handleSaveEdit">
        <RinColumn :gap="3">
          <RinGrid :cols="2" :gap="3">
            <RinInput id="edit-display" v-model="editDisplayName" :label="t('adminUsers.displayName')" required />
            <RinInput id="edit-email" v-model="editEmail" type="email" autocomplete="email" :label="t('adminProfile.email')" />
          </RinGrid>
          <RinImageUpload
            v-model="editAvatarUrl"
            :upload-fn="uploadAvatar"
            :label="t('adminProfile.avatarUrl')"
            :labels="avatarLabels"
            shape="circle"
          />
          <RinGrid :cols="2" :gap="3">
            <RinInput id="edit-pass" v-model="editPassword" type="password" autocomplete="new-password" :label="t('adminProfile.newPassword')" />
            <div class="rin-field">
              <label for="edit-role" class="rin-field-label">{{ t("adminUsers.role") }}</label>
              <RinSelect
                id="edit-role"
                :model-value="editRole"
                :options="getRoleOptionsFor(editRole)"
                @update:model-value="editRole = $event as Role"
              />
            </div>
          </RinGrid>
          <p
            v-if="getRoleDescription(editRole)"
            class="rin-text"
            data-size="xs"
            data-tone="muted"
            style="margin: 0; line-height: 1.5"
          >
            {{ getRoleDescription(editRole) }}
          </p>
          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="editDialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="savingEdit">
              {{ savingEdit ? t("common.saving") : t("common.save") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="users.length === 0"
      :empty-title="t('admin.users')"
      layout="list-card"
      :rows="4"
    >
      <div
        v-for="u in users"
        :key="u.id"
        class="admin-list-row user-list-row"
      >
        <RinRow :gap="3" align="center" class="user-row-identity">
          <span class="rin-avatar user-row-avatar" data-size="sm">
            <RinImage v-if="u.avatarUrl" :src="u.avatarUrl" :alt="u.displayName" size="xs" />
            <span v-else>{{ (u.displayName || u.username).slice(0, 1).toUpperCase() }}</span>
          </span>
          <RinColumn :gap="1" class="user-row-info">
            <RinRow :gap="2" align="center" wrap>
              <span class="rin-text user-row-name" data-size="sm" data-weight="medium">{{ u.displayName }}</span>
              <span class="rin-text user-row-handle" data-size="xs" data-tone="muted">@{{ u.username }}</span>
              <RinBadge class="user-row-badge" variant="dot" :tone="u.status === 'active' ? 'success' : 'warning'">
                {{ u.status === "active" ? t("adminUsers.status_active") : t("adminUsers.status_disabled") }}
              </RinBadge>
            </RinRow>
            <span class="rin-text user-row-meta" data-size="xs" data-tone="muted">
              {{ u.email || t("adminUsers.noEmail") }} · {{ t("adminUsers.createdAt", { date: formatIsoDate(u.createdAt) }) }}
            </span>
          </RinColumn>
        </RinRow>

        <RinRow :gap="2" align="center" wrap class="user-row-actions">
          <div class="admin-select-inline">
            <RinSelect
              :model-value="u.role"
              :options="getRoleOptionsFor(u.role)"
              size="sm"
              @update:model-value="handleRoleChange(u, $event as Role)"
            />
          </div>
          <RinButton variant="ghost" size="sm" :aria-label="t('common.edit')" :title="t('common.edit')" @click="openEditUser(u)">
            <Pencil :size="15" />
          </RinButton>
          <RinButton v-if="u.status !== 'active'" variant="secondary" size="sm" @click="handleStatusToggle(u)">
            {{ t("common.enable") }}
          </RinButton>
          <RinDropdownMenu :items="getUserMenuItems(u)" :aria-label="t('common.moreActions')" />
        </RinRow>
      </div>
    </AdminListState>

    <AdminPagination
      :page="page"
      :page-size="USERS_PAGE_SIZE"
      :total="total"
      :loading="loading"
      @change="void goToPage($event)"
    />
  </RinColumn>
</template>

<style scoped lang="less">
.user-list-row {
  padding: 0.875rem 1.25rem;
  flex-wrap: wrap;
  gap: 0.75rem 1rem;
}

.user-row-identity {
  flex: 1 1 15rem;
  min-width: 0;
}

.user-row-avatar {
  flex-shrink: 0;
}

.user-row-info {
  flex: 1 1 0%;
  min-width: 0;
}

.user-row-name,
.user-row-handle,
.user-row-meta {
  min-width: 0;
  overflow-wrap: anywhere;
}

.user-row-badge {
  flex-shrink: 0;
}

.user-row-actions {
  flex-shrink: 0;
}

@media (max-width: 639px) {
  .user-row-identity {
    flex-basis: 100%;
  }

  .user-row-actions {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
