<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinCode, RinColumn, RinPopover, RinRow, RinSegmented } from "@openrin/ui";
import { BookOpen } from "lucide-vue-next";
import { ref } from "vue";

const props = defineProps<{
  usageTab: "mcp" | "rest";
  mcpEndpoint: string;
  mcpConfigSnippet: string;
  restCurlSnippet: string;
}>();

const emit = defineEmits<{
  "update:usageTab": [value: "mcp" | "rest"];
  copy: [text: string, successMessage: string];
}>();

const { t } = useAdminI18n();
const open = ref(false);
</script>

<template>
  <RinPopover
    v-model:open="open"
    align="end"
    content-class="rin-tokens-guide-popover"
    :aria-label="t('adminTokens.usageHeading')"
  >
    <template #trigger="{ triggerAttrs }">
      <RinButton type="button" variant="secondary" size="sm" v-bind="triggerAttrs">
        <BookOpen :size="14" />
        <span>{{ t("adminTokens.usageHeading") }}</span>
      </RinButton>
    </template>

    <RinColumn :gap="4">
      <RinRow align="center" justify="between" wrap :gap="3">
        <span class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminTokens.usageHeading") }}
        </span>
        <RinSegmented
          :model-value="props.usageTab"
          :options="[
            { value: 'mcp', label: t('adminTokens.usageMcpTab') },
            { value: 'rest', label: t('adminTokens.usageRestTab') },
          ]"
          @update:model-value="emit('update:usageTab', $event as 'mcp' | 'rest')"
        />
      </RinRow>

      <template v-if="props.usageTab === 'mcp'">
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminTokens.mcpHint") }}</span>
        <RinColumn :gap="2">
          <span class="rin-text" data-size="xs" data-weight="medium">
            {{ t("adminTokens.mcpEndpointLabel") }}
          </span>
          <RinCode
            :code="props.mcpEndpoint"
            variant="row"
            copyable
            :copy-label="t('common.copy')"
            :copied-label="t('common.copied')"
          />
        </RinColumn>
        <RinColumn :gap="2">
          <span class="rin-text" data-size="xs" data-weight="medium">
            {{ t("adminTokens.mcpConfigLabel") }}
          </span>
          <RinCode
            :code="props.mcpConfigSnippet"
            variant="block"
            copyable
            :copy-label="t('common.copy')"
            :copied-label="t('common.copied')"
            @copied="emit('copy', props.mcpConfigSnippet, t('adminTokens.mcpConfigCopied'))"
          />
        </RinColumn>
      </template>

      <template v-else>
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminTokens.restHint") }}</span>
        <RinCode
          :code="props.restCurlSnippet"
          variant="block"
          copyable
          :copy-label="t('common.copy')"
          :copied-label="t('common.copied')"
        />
      </template>
    </RinColumn>
  </RinPopover>
</template>

<style lang="less">
.rin-tokens-guide-popover {
  width: min(32rem, calc(100vw - 2rem));
  max-height: min(75dvh, 36rem);
  overflow-y: auto;
  box-shadow: var(--rin-shadow-lg);
}
</style>
