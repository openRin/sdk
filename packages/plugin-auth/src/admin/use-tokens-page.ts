import {
  copyWithToast,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
} from "@openrin/admin-runtime";
import type { PatDTO } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { authPluginApi } from "./api.ts";

export const TOKENS_PAGE_SIZE = 20;

export function useTokensPage() {
  const { t } = useAdminI18n();
  const newName = ref("");
  const creating = ref(false);
  const popoverOpen = ref(false);
  const secretDialogOpen = ref(false);
  const createdSecret = ref("");
  const usageTab = ref<"mcp" | "rest">("mcp");
  const page = ref(1);
  const total = ref(0);
  const offsetForPage = () => (page.value - 1) * TOKENS_PAGE_SIZE;

  const {
    items: tokens,
    loading,
    hasLoaded,
    hydrateFromPeek,
    load: loadData,
    optimisticRemove,
  } = useCachedList<PatDTO>({
    peek: () => {
      const cached = authPluginApi.peekTokens(TOKENS_PAGE_SIZE, offsetForPage());
      if (cached) total.value = cached.total ?? cached.items.length;
      return cached?.items;
    },
    fetch: async () => {
      const res = await authPluginApi.listTokens(TOKENS_PAGE_SIZE, offsetForPage());
      total.value = res.total ?? res.items.length;
      return res.items;
    },
    errorMessage: () => t("common.error"),
  });

  const batch = useBatchSelection(tokens);

  async function goToPage(nextPage: number) {
    const totalPages = Math.max(1, Math.ceil(total.value / TOKENS_PAGE_SIZE));
    const clamped = Math.max(1, Math.min(totalPages, Math.floor(nextPage)));
    if (clamped === page.value) return;
    page.value = clamped;
    batch.clearSelection();
    hydrateFromPeek();
    await loadData();
  }
  const mcpEndpoint = `${window.location.origin}/api/mcp`;

  function buildMcpConfigJson(tokenValue: string): string {
    return JSON.stringify(
      {
        mcpServers: {
          rin: {
            url: mcpEndpoint,
            headers: {
              Authorization: `Bearer ${tokenValue}`,
            },
          },
        },
      },
      null,
      2,
    );
  }

  const mcpConfigSnippet = computed(() =>
    buildMcpConfigJson(t("adminTokens.tokenPlaceholderSecret")),
  );

  const restCurlSnippet = computed(
    () =>
      `curl -H "Authorization: Bearer ${t("adminTokens.tokenPlaceholderSecret")}" \\\n  ${origin}/api/v1/auth/me\n\ncurl -H "Authorization: Bearer ${t("adminTokens.tokenPlaceholderSecret")}" \\\n  ${origin}/api/v1/site`,
  );

  onMounted(() => loadData());

  async function handleCreate() {
    if (creating.value) return;
    const trimmedName = newName.value.trim();
    if (!trimmedName) return;
    creating.value = true;
    createdSecret.value = "";
    try {
      const res = await authPluginApi.createToken({ name: trimmedName });
      createdSecret.value = res.token;
      total.value += 1;
      if (page.value === 1) {
        tokens.value = [res.pat, ...tokens.value.filter((item) => item.id !== res.pat.id)].slice(
          0,
          TOKENS_PAGE_SIZE,
        );
      } else {
        page.value = 1;
        await loadData();
      }
      newName.value = "";
      popoverOpen.value = false;
      secretDialogOpen.value = true;
    } catch (err) {
      toastApiError(err, t("adminTokens.createFailed"));
    } finally {
      creating.value = false;
    }
  }

  async function copyText(text: string, successMessage = t("common.copied")) {
    await copyWithToast(text, {
      success: successMessage,
      error: t("common.copyFailed"),
    });
  }

  async function handleDelete(id: number) {
    const ok = await optimisticRemove(id, () => authPluginApi.deleteToken(id), {
      fallbackError: t("common.error"),
    });
    if (!ok) return;
    batch.removeFromSelection(id);
    total.value = Math.max(0, total.value - 1);
    if (tokens.value.length === 0 && page.value > 1) {
      await goToPage(page.value - 1);
    }
  }

  async function confirmBatchRevoke() {
    const ids = batch.selectedItems.value.map((item) => item.id);
    if (ids.length === 0 || batch.effectiveBusy.value) return;
    const ok = await confirmDialog({
      title: t("adminConfirm.batchRevokeTokensTitle"),
      description: t("adminConfirm.batchRevokeTokensDesc", { count: ids.length }),
      confirmLabel: t("adminTokens.batchRevoke"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;

    batch.busy.value = true;
    try {
      const res = await authPluginApi.batchTokens({ ids, action: "delete" });
      const removed = new Set(res.affectedIds.length > 0 ? res.affectedIds : ids);
      tokens.value = tokens.value.filter((item) => !removed.has(item.id));
      total.value = Math.max(0, total.value - res.affectedCount);
      batch.clearSelection();
      toast.success(t("adminTokens.batchRevoked", { count: res.affectedCount }));
      if (tokens.value.length === 0 && page.value > 1) {
        await goToPage(page.value - 1);
      } else if (total.value > tokens.value.length) {
        await loadData();
      }
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      batch.busy.value = false;
    }
  }

  async function confirmDelete(item: PatDTO) {
    const ok = await confirmDialog({
      title: t("adminConfirm.deleteTokenTitle"),
      description: t("adminConfirm.deleteTokenDesc", { name: item.name }),
      confirmLabel: t("adminConfirm.revokeToken"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await handleDelete(item.id);
  }

  function getTokenMenuItems(item: PatDTO): RinDropdownMenuItem[] {
    return [
      {
        id: "revoke",
        label: t("adminConfirm.revokeToken"),
        icon: Trash2,
        tone: "danger",
        onSelect: () => {
          void confirmDelete(item);
        },
      },
    ];
  }

  return {
    t,
    newName,
    creating,
    popoverOpen,
    secretDialogOpen,
    createdSecret,
    usageTab,
    tokens,
    page,
    total,
    goToPage,
    loading,
    hasLoaded,
    batch,
    mcpEndpoint,
    buildMcpConfigJson,
    mcpConfigSnippet,
    restCurlSnippet,
    handleCreate,
    copyText,
    confirmBatchRevoke,
    getTokenMenuItems,
  };
}
