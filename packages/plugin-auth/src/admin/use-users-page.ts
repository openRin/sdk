import {
  sessionState,
  setSessionUser,
  toastApiError,
  useAdminI18n,
  useAvatarUpload,
  useCachedList,
} from "@openrin/admin-runtime";
import type { Role, RoleDTO, UserDTO } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, type RinSelectOption, toast } from "@openrin/ui";
import { Ban, Pencil, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { authPluginApi } from "./api.ts";
import {
  FALLBACK_ROLES,
  resolveRoleDtoLabel,
  resolveRoleIdDescription,
  resolveRoleIdLabel,
} from "./auth-helpers.ts";

export const USERS_PAGE_SIZE = 20;

export function useUsersPage() {
  const { t, tryT, locale } = useAdminI18n();
  const { uploadAvatar, avatarLabels } = useAvatarUpload();
  const currentUser = computed(() => sessionState.user);
  const roles = ref<RoleDTO[]>(authPluginApi.peekAuthRoles()?.items ?? [...FALLBACK_ROLES]);
  const page = ref(1);
  const total = ref(0);
  const offsetForPage = () => (page.value - 1) * USERS_PAGE_SIZE;
  const {
    items: users,
    loading,
    hasLoaded,
    hydrateFromPeek,
    load: loadData,
    optimisticRemove,
  } = useCachedList<UserDTO>({
    peek: () => {
      const cached = authPluginApi.peekUsers(USERS_PAGE_SIZE, offsetForPage());
      if (cached) total.value = cached.total ?? cached.items.length;
      return cached?.items;
    },
    fetch: async () => {
      const res = await authPluginApi.listUsers(USERS_PAGE_SIZE, offsetForPage());
      total.value = res.total ?? res.items.length;
      return res.items;
    },
    errorMessage: () => t("adminUsers.loadFailed"),
  });

  async function goToPage(nextPage: number) {
    const totalPages = Math.max(1, Math.ceil(total.value / USERS_PAGE_SIZE));
    const clamped = Math.max(1, Math.min(totalPages, Math.floor(nextPage)));
    if (clamped === page.value) return;
    page.value = clamped;
    hydrateFromPeek();
    await loadData();
  }

  onMounted(() => {
    void loadData();
    void authPluginApi
      .fetchAuthRoles()
      .then((res) => {
        if (res.items.length > 0) {
          roles.value = [...res.items].sort((a, b) => a.order - b.order);
        }
      })
      .catch(() => {
        // Keep builtin fallback roles
      });
  });

  const dialogOpen = ref(false);
  const editDialogOpen = ref(false);
  const editingUser = ref<UserDTO | null>(null);
  const editDisplayName = ref("");
  const editEmail = ref("");
  const editAvatarUrl = ref("");
  const editPassword = ref("");
  const editRole = ref<Role>("author");
  const savingEdit = ref(false);

  const newUsername = ref("");
  const newDisplayName = ref("");
  const newPassword = ref("");
  const newRole = ref<Role>("author");
  const creating = ref(false);

  const roleOptions = computed<RinSelectOption[]>(() =>
    roles.value.map((role) => ({
      value: role.id,
      label: resolveRoleDtoLabel(role, locale.value, tryT),
    })),
  );

  function getRoleOptionsFor(roleId: string): RinSelectOption[] {
    if (roleOptions.value.some((option) => option.value === roleId)) {
      return roleOptions.value;
    }
    return [
      ...roleOptions.value,
      {
        value: roleId,
        label: resolveRoleIdLabel(roleId, roles.value, locale.value, tryT),
      },
    ];
  }

  function getRoleDescription(roleId: string): string {
    return resolveRoleIdDescription(roleId, roles.value, locale.value, tryT);
  }

  function openEditUser(user: UserDTO) {
    editingUser.value = user;
    editDisplayName.value = user.displayName;
    editEmail.value = user.email ?? "";
    editAvatarUrl.value = user.avatarUrl ?? "";
    editPassword.value = "";
    editRole.value = user.role;
    editDialogOpen.value = true;
  }

  async function handleSaveEdit() {
    if (!editingUser.value || savingEdit.value) return;
    savingEdit.value = true;
    try {
      const res = await authPluginApi.updateUser(editingUser.value.id, {
        displayName: editDisplayName.value.trim(),
        email: editEmail.value.trim() || null,
        avatarUrl: editAvatarUrl.value.trim() || null,
        password: editPassword.value || undefined,
        role: editRole.value !== editingUser.value.role ? editRole.value : undefined,
      });
      if (currentUser.value?.id === res.user.id) setSessionUser(res.user);
      const idx = users.value.findIndex((item) => item.id === res.user.id);
      if (idx !== -1) users.value[idx] = res.user;
      editDialogOpen.value = false;
      toast.success(t("adminUsers.userUpdated", { username: res.user.username }));
    } catch (err) {
      toastApiError(err, t("adminUsers.updateFailed"));
    } finally {
      savingEdit.value = false;
    }
  }

  async function handleCreateUser() {
    if (creating.value) return;
    creating.value = true;
    try {
      await authPluginApi.createUser({
        username: newUsername.value,
        displayName: newDisplayName.value || newUsername.value,
        password: newPassword.value,
        role: newRole.value,
      });
      newUsername.value = "";
      newDisplayName.value = "";
      newPassword.value = "";
      dialogOpen.value = false;
      toast.success(t("adminUsers.userCreated"));
      await loadData();
    } catch (err) {
      toastApiError(err, t("adminUsers.createFailed"));
    } finally {
      creating.value = false;
    }
  }

  async function handleRoleChange(user: UserDTO, role: Role) {
    const idx = users.value.findIndex((item) => item.id === user.id);
    const prev = idx !== -1 ? users.value[idx] : null;
    if (idx !== -1 && prev) users.value[idx] = { ...prev, role };
    try {
      await authPluginApi.updateUser(user.id, { role });
      toast.success(t("adminUsers.roleUpdated", { username: user.username }));
    } catch (err) {
      if (idx !== -1 && prev && users.value[idx]?.id === user.id) users.value[idx] = prev;
      toastApiError(err, t("adminUsers.updateFailed"));
    }
  }

  async function handleStatusToggle(user: UserDTO) {
    const idx = users.value.findIndex((item) => item.id === user.id);
    const prev = idx !== -1 ? users.value[idx] : null;
    const nextStatus = user.status === "active" ? "disabled" : "active";
    if (idx !== -1 && prev) users.value[idx] = { ...prev, status: nextStatus };
    try {
      await authPluginApi.updateUser(user.id, { status: nextStatus });
      toast.success(t("adminUsers.statusUpdated", { username: user.username }));
    } catch (err) {
      if (idx !== -1 && prev && users.value[idx]?.id === user.id) users.value[idx] = prev;
      toastApiError(err, t("adminUsers.updateFailed"));
    }
  }

  async function handleDelete(user: UserDTO) {
    const ok = await optimisticRemove(user.id, () => authPluginApi.deleteUser(user.id), {
      fallbackError: t("adminUsers.deleteFailed"),
    });
    if (!ok) return;
    total.value = Math.max(0, total.value - 1);
    toast.success(t("adminUsers.userDeleted", { username: user.username }));
    if (users.value.length === 0 && page.value > 1) {
      await goToPage(page.value - 1);
    }
  }

  async function confirmDisable(user: UserDTO) {
    const ok = await confirmDialog({
      title: t("adminConfirm.disableUserTitle"),
      description: t("adminConfirm.disableUserDesc", { username: user.username }),
      confirmLabel: t("common.disable"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await handleStatusToggle(user);
  }

  async function confirmDelete(user: UserDTO) {
    const ok = await confirmDialog({
      title: t("adminConfirm.deleteUserTitle"),
      description: t("adminConfirm.deleteUserDesc", { username: user.username }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await handleDelete(user);
  }

  function getUserMenuItems(user: UserDTO): RinDropdownMenuItem[] {
    const isSelf = user.id === currentUser.value?.id;
    const menu: RinDropdownMenuItem[] = [
      { id: "edit", label: t("common.edit"), icon: Pencil, onSelect: () => openEditUser(user) },
    ];
    if (user.status === "active") {
      menu.push({
        id: "disable",
        label: t("common.disable"),
        icon: Ban,
        tone: "danger",
        disabled: isSelf,
        onSelect: () => void confirmDisable(user),
      });
    }
    menu.push({
      id: "delete",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      disabled: isSelf,
      onSelect: () => void confirmDelete(user),
    });
    return menu;
  }

  return {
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
  };
}
