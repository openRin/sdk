<script setup lang="ts">
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
} from "@openrin/ui";
import { ChevronDown, ChevronRight, FileText } from "lucide-vue-next";
import type {
  NotificationChannelDTO,
  NotificationEventDTO,
  NotificationProviderDTO,
} from "./api.ts";
import ChannelDriverFields from "./ChannelDriverFields.vue";
import { useChannelEditor } from "./use-channel-editor.ts";

const props = defineProps<{
  open: boolean;
  channel: NotificationChannelDTO | null;
  providers: readonly NotificationProviderDTO[];
  events: readonly NotificationEventDTO[];
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  saved: [item: NotificationChannelDTO];
}>();

const {
  t,
  saving,
  showTemplates,
  selectedTemplateScope,
  newRecipientDraft,
  form,
  localizeMeta,
  localizeField,
  currentProvider,
  isEmailProvider,
  deliveryScope,
  setDeliveryScope,
  isRecipientOnlyEmail,
  deliveryScopeOptions,
  providerOptions,
  subscribableEvents,
  optInEvents,
  templateScopeOptions,
  canLoadDefaultTemplate,
  activeSubjectPlaceholder,
  activeBodyPlaceholder,
  activeTemplateEntry,
  availableVariables,
  toggleEvent,
  getArrayValue,
  addRecipient,
  removeRecipient,
  loadDefaultTemplate,
  insertVariable,
  handleSubmit,
} = useChannelEditor(props, emit);
</script>

<template>
  <RinDialog
    :open="props.open"
    size="lg"
    :title="props.channel ? t('adminNotifications.editChannel') : t('adminNotifications.addChannel')"
    @update:open="emit('update:open', $event)"
  >
    <form id="notifications-channel-form" @submit.prevent="handleSubmit">
      <RinColumn :gap="4">
        <RinGrid :cols="2" :gap="3">
          <RinInput
            id="notif-name"
            v-model="form.name"
            :label="t('adminNotifications.channelName')"
            :placeholder="t('adminNotifications.channelNamePlaceholder')"
            required
          />
          <RinSelect
            id="notif-provider"
            v-model="form.providerId"
            :label="t('adminNotifications.providerLabel')"
            :options="providerOptions"
            :disabled="Boolean(props.channel)"
          />
        </RinGrid>

        <RinRow v-if="currentProvider" :gap="2" align="center" wrap>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ localizeMeta(currentProvider, currentProvider.i18n).description }}
          </span>
          <RinBadge v-if="currentProvider.runtimeStatus.detail" tone="muted">
            {{ currentProvider.runtimeStatus.detail }}
          </RinBadge>
        </RinRow>

        <RinCheckbox
          id="notif-enabled"
          v-model="form.enabled"
          :label="t('adminNotifications.enabledLabel')"
        />

        <ChannelDriverFields
          v-if="currentProvider"
          :schema="currentProvider.configSchema"
          :config="form.config"
          :set-secrets="props.channel?.setSecrets ?? []"
          :new-recipient-draft="newRecipientDraft"
          :localize-field="localizeField"
          :get-array-value="getArrayValue"
          :add-recipient="addRecipient"
          :remove-recipient="removeRecipient"
        />

        <RinSelect
          v-if="isEmailProvider"
          id="notif-delivery-scope"
          :model-value="deliveryScope"
          :label="t('adminNotifications.deliveryScopeLabel')"
          :options="deliveryScopeOptions"
          @update:model-value="setDeliveryScope"
        />

        <RinColumn :gap="2">
          <span class="rin-text" data-size="sm" data-weight="medium">
            {{ t("adminNotifications.eventsLabel") }}
          </span>
          <template v-if="!isRecipientOnlyEmail">
            <RinCheckbox
              id="notif-events-all"
              v-model="form.allEvents"
              :label="t('adminNotifications.allEvents')"
            />
            <template v-if="form.allEvents && optInEvents.length > 0">
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{ t("adminNotifications.allEventsOptInHint") }}
              </span>
              <RinGrid :cols="2" :gap="2">
                <RinCheckbox
                  v-for="ev in optInEvents"
                  :key="ev.id"
                  :id="`notif-ev-${ev.id}`"
                  :model-value="form.selectedEvents.includes(ev.id)"
                  @update:model-value="toggleEvent(ev.id, $event)"
                >
                  <span class="notifications-event-option">
                    <span>{{ localizeMeta(ev, ev.i18n).name }}</span>
                    <RinBadge tone="muted">{{ t("adminNotifications.optInBadge") }}</RinBadge>
                  </span>
                </RinCheckbox>
              </RinGrid>
            </template>
            <RinGrid v-else-if="!form.allEvents" :cols="2" :gap="2">
              <RinCheckbox
                v-for="ev in subscribableEvents"
                :key="ev.id"
                :id="`notif-ev-${ev.id}`"
                :model-value="form.selectedEvents.includes(ev.id)"
                @update:model-value="toggleEvent(ev.id, $event)"
              >
                <span class="notifications-event-option">
                  <span>{{ localizeMeta(ev, ev.i18n).name }}</span>
                  <RinBadge v-if="ev.optInOnly" tone="muted">
                    {{ t("adminNotifications.optInBadge") }}
                  </RinBadge>
                </span>
              </RinCheckbox>
            </RinGrid>
          </template>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminNotifications.readerEventsHint") }}
          </span>
        </RinColumn>

        <RinColumn :gap="2">
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            style="width: fit-content;"
            @click="showTemplates = !showTemplates"
          >
            <ChevronDown v-if="showTemplates" :size="15" />
            <ChevronRight v-else :size="15" />
            <span>{{ t("adminNotifications.templatesToggle") }}</span>
          </RinButton>

          <div v-if="showTemplates" class="notifications-template-box">
            <RinColumn :gap="3">
              <RinColumn :gap="1">
                <RinRow :gap="2" align="end" wrap class="notifications-tpl-scope-row">
                  <RinSelect
                    id="notif-tpl-scope"
                    v-model="selectedTemplateScope"
                    :label="t('adminNotifications.templateScope')"
                    :options="templateScopeOptions"
                    class="notifications-tpl-scope-select"
                  />
                  <RinButton
                    v-if="canLoadDefaultTemplate"
                    type="button"
                    variant="secondary"
                    size="md"
                    class="notifications-tpl-load-btn"
                    @click="loadDefaultTemplate"
                  >
                    <FileText :size="14" />
                    <span>{{ t("adminNotifications.templateLoadDefault") }}</span>
                  </RinButton>
                </RinRow>
                <span
                  v-if="selectedTemplateScope === 'default'"
                  class="rin-text"
                  data-size="xs"
                  data-tone="muted"
                >
                  {{ t("adminNotifications.templateDefaultScopeHint") }}
                </span>
              </RinColumn>
              <RinInput
                v-if="currentProvider?.supportsSubject"
                id="notif-tpl-subject"
                v-model="activeTemplateEntry.subject"
                :label="t('adminNotifications.templateSubject')"
                :placeholder="activeSubjectPlaceholder"
              />
              <RinTextarea
                id="notif-tpl-body"
                v-model="activeTemplateEntry.body"
                :rows="5"
                :label="
                  currentProvider?.category === 'webhook'
                    ? t('adminNotifications.templateWebhookBody')
                    : t('adminNotifications.templateBody')
                "
                :placeholder="activeBodyPlaceholder"
              />
              <RinColumn :gap="1">
                <span class="rin-text" data-size="xs" data-tone="muted">
                  {{ t("adminNotifications.templateVariablesHint") }}
                </span>
                <div class="notifications-var-chips">
                  <button
                    v-for="vName in availableVariables"
                    :key="vName"
                    type="button"
                    class="notifications-var-chip"
                    @click="insertVariable(vName)"
                  >
                    {{ `\{\{${vName}\}\}` }}
                  </button>
                </div>
              </RinColumn>
            </RinColumn>
          </div>
        </RinColumn>

        <RinRow :gap="2" justify="end">
          <RinButton type="button" variant="secondary" @click="emit('update:open', false)">
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton type="submit" :disabled="saving">
            {{ saving ? t("common.saving") : t("common.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
