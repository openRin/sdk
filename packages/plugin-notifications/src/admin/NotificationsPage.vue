<script setup lang="ts">
import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { AdminPagination, AdminSectionCard, AdminSkeleton } from "@openrin/admin-ui";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinColumn,
  RinEmptyState,
  RinPopover,
  RinRow,
  toast,
} from "@openrin/ui";
import { Info, Pencil, Plus, Send, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { type NotificationDeliveryScope, resolveDeliveryScope } from "../delivery-scope.ts";
import {
  type NotificationChannelDTO,
  type NotificationEventDTO,
  type NotificationProviderDTO,
  notificationsApi,
} from "./api.ts";
import ChannelEditorDialog from "./ChannelEditorDialog.vue";

const { locale, t } = useAdminI18n();

const loading = ref(true);
const providers = ref<NotificationProviderDTO[]>([]);
const events = ref<NotificationEventDTO[]>([]);
const channels = ref<NotificationChannelDTO[]>([]);
const CHANNELS_PAGE_SIZE = 20;
const page = ref(1);
const pagedChannels = computed(() =>
  channels.value.slice((page.value - 1) * CHANNELS_PAGE_SIZE, page.value * CHANNELS_PAGE_SIZE),
);

const editorOpen = ref(false);
const providersOpen = ref(false);
const editingChannel = ref<NotificationChannelDTO | null>(null);
const testingId = ref<number | null>(null);
const togglingId = ref<number | null>(null);

const providerById = computed(() => new Map(providers.value.map((p) => [p.id, p])));
const eventById = computed(() => new Map(events.value.map((e) => [e.id, e])));

function localizeName(fallback: string, i18n?: Record<string, { name?: string }>): string {
  return i18n?.[locale.value]?.name || fallback;
}

function formatChannelTarget(ch: NotificationChannelDTO): string {
  const cfg = ch.config;
  if (Array.isArray(cfg.to) && cfg.to.length > 0) {
    return cfg.to.join(", ");
  }
  if (typeof cfg.url === "string" && cfg.url) {
    return cfg.url;
  }
  return "";
}

function getChannelScope(ch: NotificationChannelDTO): NotificationDeliveryScope {
  if (providerById.value.get(ch.providerId)?.category !== "email") return "both";
  return resolveDeliveryScope(ch.config);
}

function formatEventLabel(eventId: string): string {
  if (eventId === "*") return t("adminNotifications.allEvents");
  const ev = eventById.value.get(eventId);
  return ev ? localizeName(ev.name, ev.i18n) : eventId;
}

async function loadAll() {
  loading.value = true;
  try {
    const [metaRes, channelsRes] = await Promise.all([
      notificationsApi.getMeta(),
      notificationsApi.listChannels(),
    ]);
    providers.value = metaRes.providers;
    events.value = metaRes.events;
    channels.value = channelsRes.items;
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadAll();
});

function openCreate() {
  editingChannel.value = null;
  editorOpen.value = true;
}

function openEdit(ch: NotificationChannelDTO) {
  editingChannel.value = ch;
  editorOpen.value = true;
}

function handleSaved(item: NotificationChannelDTO) {
  const idx = channels.value.findIndex((c) => c.id === item.id);
  if (idx >= 0) {
    channels.value[idx] = item;
  } else {
    channels.value.push(item);
  }
}

async function handleToggle(ch: NotificationChannelDTO) {
  if (togglingId.value !== null) return;
  togglingId.value = ch.id;
  try {
    const res = await notificationsApi.toggleChannel(ch.id);
    handleSaved(res.item);
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    togglingId.value = null;
  }
}

async function handleTest(ch: NotificationChannelDTO) {
  if (testingId.value !== null) return;
  testingId.value = ch.id;
  try {
    const res = await notificationsApi.testChannel(ch.id, "test.ping");
    if (res.result.ok) {
      toast.success(t("adminNotifications.testSuccess"));
    } else {
      toast.error(
        t("adminNotifications.testFailed", { error: res.result.error ?? "Unknown error" }),
      );
    }
    const listRes = await notificationsApi.listChannels();
    channels.value = listRes.items;
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    testingId.value = null;
  }
}

async function handleDelete(ch: NotificationChannelDTO) {
  const confirmed = await confirmDialog({
    title: t("adminNotifications.deleteTitle"),
    description: t("adminNotifications.deleteConfirm", { name: ch.name }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!confirmed) return;
  try {
    await notificationsApi.deleteChannel(ch.id);
    channels.value = channels.value.filter((item) => item.id !== ch.id);
    toast.success(t("adminNotifications.deleted"));
  } catch (err) {
    toastApiError(err, t("common.error"));
  }
}
</script>

<template>
  <div>
    <AdminSkeleton v-if="loading" variant="list" />
    <RinColumn v-else :gap="5">
      <AdminSectionCard
        :title="t('adminNotifications.channelsTitle')"
        :description="t('adminNotifications.channelsDesc')"
        :gap="4"
      >
        <template #actions>
          <RinRow :gap="2" align="center" wrap>
            <RinPopover
              v-model:open="providersOpen"
              align="end"
              content-class="notifications-providers-popover"
              :aria-label="t('adminNotifications.providersTitle')"
            >
              <template #trigger="{ triggerAttrs }">
                <RinButton type="button" variant="secondary" size="sm" v-bind="triggerAttrs">
                  <Info :size="14" />
                  <span>{{ t("adminNotifications.providersTitle") }}</span>
                </RinButton>
              </template>
              <RinColumn :gap="3">
                <span class="rin-text" data-size="xs" data-tone="muted">
                  {{ t("adminNotifications.providersDesc") }}
                </span>
                <div class="notifications-provider-strip">
                  <div v-for="p in providers" :key="p.id" class="notifications-provider-pill">
                    <span class="rin-text" data-size="xs" data-weight="semibold">
                      {{ localizeName(p.name, p.i18n) }}
                    </span>
                    <RinBadge variant="dot" :tone="p.runtimeStatus.available ? 'success' : 'muted'">
                      {{ p.runtimeStatus.detail || (p.runtimeStatus.available ? t("common.enabled") : t("common.disabled")) }}
                    </RinBadge>
                  </div>
                </div>
              </RinColumn>
            </RinPopover>
            <RinButton type="button" size="sm" @click="openCreate">
              <Plus :size="15" />
              <span>{{ t("adminNotifications.addChannel") }}</span>
            </RinButton>
          </RinRow>
        </template>

        <RinEmptyState
          v-if="channels.length === 0"
          :title="t('adminNotifications.emptyTitle')"
          :description="t('adminNotifications.emptyDesc')"
        >
          <template #action>
            <RinButton type="button" size="sm" @click="openCreate">
              <Plus :size="15" />
              <span>{{ t("adminNotifications.addChannel") }}</span>
            </RinButton>
          </template>
        </RinEmptyState>

        <RinColumn v-else :gap="3">
          <div v-for="ch in pagedChannels" :key="ch.id" class="notifications-channel-card">
            <RinColumn :gap="3">
              <RinRow :gap="3" align="center" justify="between" wrap>
                <RinColumn :gap="1" style="min-width: 0; flex: 1 1 16rem;">
                  <div class="notifications-channel-meta">
                    <span class="rin-text" data-size="sm" data-weight="semibold">{{ ch.name }}</span>
                    <RinBadge variant="dot" :tone="ch.enabled ? 'success' : 'muted'">
                      {{ ch.enabled ? t("common.enabled") : t("common.disabled") }}
                    </RinBadge>
                    <RinBadge v-if="ch.lastStatus && ch.lastStatus !== 'ok'" tone="danger">
                      {{ t("adminNotifications.lastError") }}
                    </RinBadge>
                  </div>
                  <span class="rin-text" data-size="xs" data-tone="muted">
                    {{
                      providerById.get(ch.providerId)
                        ? localizeName(
                            providerById.get(ch.providerId)!.name,
                            providerById.get(ch.providerId)!.i18n,
                          )
                        : ch.providerId
                    }}<template v-if="formatChannelTarget(ch)"> · {{ formatChannelTarget(ch) }}</template>
                  </span>
                  <span v-if="ch.lastError" class="rin-text" data-size="xs" data-tone="danger">
                    {{ ch.lastError }}
                  </span>
                </RinColumn>

                <RinRow :gap="2" align="center" wrap>
                  <RinButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    :disabled="testingId === ch.id"
                    @click="handleTest(ch)"
                  >
                    <Send :size="14" />
                    <span>{{ testingId === ch.id ? t("adminNotifications.testing") : t("adminNotifications.test") }}</span>
                  </RinButton>
                  <RinButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    :disabled="togglingId === ch.id"
                    @click="handleToggle(ch)"
                  >
                    {{ ch.enabled ? t("common.disable") : t("common.enable") }}
                  </RinButton>
                  <RinButton type="button" size="sm" variant="secondary" @click="openEdit(ch)">
                    <Pencil :size="14" />
                    <span>{{ t("common.edit") }}</span>
                  </RinButton>
                  <RinButton type="button" size="sm" variant="ghost" :aria-label="t('common.delete')" :title="t('common.delete')" @click="handleDelete(ch)">
                    <Trash2 :size="14" />
                  </RinButton>
                </RinRow>
              </RinRow>

              <div
                v-if="getChannelScope(ch) !== 'both' || ch.events.length > 0"
                class="rin-text"
                data-size="xs"
                data-tone="muted"
              >
                <template v-if="getChannelScope(ch) === 'admin_only'">
                  {{ t("adminNotifications.scopeAdminOnlyBadge") }}
                </template>
                <template v-else-if="getChannelScope(ch) === 'recipient_only'">
                  {{ t("adminNotifications.scopeRecipientOnlyBadge") }}
                </template>
                <template v-if="getChannelScope(ch) !== 'recipient_only' && ch.events.length > 0">
                  <template v-if="getChannelScope(ch) !== 'both'"> · </template>{{ ch.events.map(formatEventLabel).join(" · ") }}
                </template>
              </div>
            </RinColumn>
          </div>
          <AdminPagination
            :page="page"
            :page-size="CHANNELS_PAGE_SIZE"
            :total="channels.length"
            @change="page = $event"
          />
        </RinColumn>
      </AdminSectionCard>
    </RinColumn>

    <ChannelEditorDialog
      v-model:open="editorOpen"
      :channel="editingChannel"
      :providers="providers"
      :events="events"
      @saved="handleSaved"
    />
  </div>
</template>
