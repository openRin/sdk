<script setup lang="ts">
import { formatIsoDate } from "@openrin/admin-runtime";
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  AdminPagination,
} from "@openrin/admin-ui";
import {
  RinButton,
  RinCallout,
  RinCheckbox,
  RinCode,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  RinInput,
  RinPopover,
  RinRow,
} from "@openrin/ui";
import { KeyRound, Plug, Trash2 } from "lucide-vue-next";
import TokensGuidePopover from "./TokensGuidePopover.vue";
import { TOKENS_PAGE_SIZE, useTokensPage } from "./use-tokens-page.ts";

const {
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
} = useTokensPage();
</script>

<template>
  <RinColumn :gap="6" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <AdminBatchControls
          :selecting="batch.selecting.value"
          :total="tokens.length"
          :selected-count="batch.selectedCount.value"
          :all-selected="batch.allSelected.value"
          :some-selected="batch.someSelected.value"
          :disabled="batch.effectiveBusy.value"
          @enter="batch.enterSelection"
          @exit="batch.exitSelection"
          @toggle-all="batch.toggleAll"
        />
      </RinRow>
      <RinRow :gap="2" align="center" wrap>
        <TokensGuidePopover
          v-model:usage-tab="usageTab"
          :mcp-endpoint="mcpEndpoint"
          :mcp-config-snippet="mcpConfigSnippet"
          :rest-curl-snippet="restCurlSnippet"
          @copy="copyText"
        />
        <RinPopover
          v-model:open="popoverOpen"
          align="end"
          :aria-label="t('adminTokens.generateHeading')"
        >
          <template #trigger="{ triggerAttrs }">
            <RinButton size="sm" v-bind="triggerAttrs">
              <KeyRound :size="14" />
              <span>{{ t("adminTokens.generateHeading") }}</span>
            </RinButton>
          </template>
          <form @submit.prevent="handleCreate">
            <RinColumn :gap="3">
              <RinInput
                id="pat-name"
                v-model="newName"
                :label="t('adminTokens.tokenName')"
                :placeholder="t('adminTokens.tokenPlaceholder')"
                required
              />
              <RinRow :gap="2" justify="end">
                <RinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  :disabled="creating"
                  @click="popoverOpen = false"
                >
                  {{ t("common.cancel") }}
                </RinButton>
                <RinButton type="submit" size="sm" :disabled="creating">
                  {{ creating ? t("common.loading") : t("adminTokens.generateButton") }}
                </RinButton>
              </RinRow>
            </RinColumn>
          </form>
        </RinPopover>
      </RinRow>
    </RinRow>

    <RinDialog v-model:open="secretDialogOpen" :title="t('adminTokens.generateHeading')" size="md">
      <RinColumn :gap="3">
        <RinCallout tone="success" :description="t('adminTokens.secretNotice')" compact>
          <RinCode
            :code="createdSecret"
            variant="row"
            copyable
            :copy-label="t('common.copy')"
            :copied-label="t('common.copied')"
          />
        </RinCallout>
        <RinRow justify="end">
          <RinButton
            variant="secondary"
            size="sm"
            @click="copyText(buildMcpConfigJson(createdSecret), t('adminTokens.mcpConfigCopied'))"
          >
            <Plug :size="14" />
            <span>{{ t("adminTokens.copyMcpConfig") }}</span>
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinDialog>

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="tokens.length === 0"
      :empty-title="t('adminTokens.empty')"
      layout="list-card"
      :rows="3"
    >
      <div
        v-for="item in tokens"
        :key="item.id"
        class="admin-list-row admin-selectable-row token-list-row"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(item.id) ? 'true' : 'false'"
        @click="batch.handleItemClick(item.id, $event)"
      >
        <RinRow :gap="3" align="start" class="token-row-main">
          <RinCheckbox
            v-if="batch.selecting.value"
            class="admin-select-checkbox"
            :model-value="batch.isSelected(item.id)"
            :disabled="batch.effectiveBusy.value"
            :aria-label="t('adminBatch.selectItem', { label: item.name })"
            @select="(checked, ev) => batch.toggleItem(item.id, checked, ev)"
          />
          <RinColumn :gap="1" class="token-row-content">
            <RinRow :gap="2" align="center" wrap>
              <span class="rin-text token-row-name" data-size="sm" data-weight="medium">{{ item.name }}</span>
              <RinCode :code="`${item.prefix}...`" variant="chip" class="token-row-badge" />
            </RinRow>
            <span class="rin-text token-row-meta" data-size="xs" data-tone="muted">
              {{ t("adminTokens.createdAt", { date: formatIsoDate(item.createdAt) }) }} ·
              {{
                t("adminTokens.lastUsed", {
                  date: item.lastUsedAt ? formatIsoDate(item.lastUsedAt) : t("adminTokens.neverUsed"),
                })
              }}
            </span>
          </RinColumn>
        </RinRow>
        <div class="token-row-actions">
          <RinDropdownMenu :items="getTokenMenuItems(item)" :aria-label="t('common.moreActions')" />
        </div>
      </div>
    </AdminListState>

    <AdminPagination
      :page="page"
      :page-size="TOKENS_PAGE_SIZE"
      :total="total"
      :loading="loading"
      @change="void goToPage($event)"
    />

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :busy="batch.effectiveBusy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchRevoke()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminTokens.batchRevoke") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>

<style scoped lang="less">
.token-list-row {
  padding: 0.875rem 1.25rem;
  flex-wrap: nowrap;
  align-items: flex-start;
  gap: 0.75rem;
}

.token-row-main,
.token-row-content {
  min-width: 0;
  flex: 1 1 0%;
}

.token-row-name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.token-row-badge {
  flex-shrink: 0;
}

.token-row-meta {
  overflow-wrap: anywhere;
}

.token-row-actions {
  flex-shrink: 0;
}
</style>
