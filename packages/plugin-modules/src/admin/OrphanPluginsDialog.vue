<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { PluginOrphanDataDTO } from "@openrin/contracts";
import { RinButton, RinColumn, RinDialog, RinRow } from "@openrin/ui";
import { Trash2 } from "lucide-vue-next";

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  orphans: readonly PluginOrphanDataDTO[];
}>();

const emit = defineEmits<{
  purge: [id: string, name: string];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminModules.orphanedTitle')" size="md">
    <RinColumn :gap="3">
      <p class="rin-text" data-size="xs" data-tone="muted" style="margin: 0;">
        {{ t("adminModules.orphanedDesc") }}
      </p>
      <div class="orphan-list">
        <RinRow
          v-for="orphan in props.orphans"
          :key="orphan.pluginId"
          align="center"
          justify="between"
          :gap="3"
          class="orphan-row"
        >
          <RinColumn :gap="1" style="min-width: 0; flex: 1 1 0%;">
            <code class="rin-text" data-size="sm" data-weight="medium">{{ orphan.pluginId }}</code>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{
                t("adminModules.orphanedMeta", {
                  tables: orphan.tables.length,
                  kv: orphan.kvCount,
                  migrations: orphan.migrationCount,
                })
              }}
            </span>
          </RinColumn>
          <RinButton
            variant="danger"
            size="sm"
            @click="emit('purge', orphan.pluginId, orphan.pluginId)"
          >
            <Trash2 :size="14" />
            <span>{{ t("adminModules.purgeAction") }}</span>
          </RinButton>
        </RinRow>
      </div>
    </RinColumn>
  </RinDialog>
</template>

<style src="./modules-page.less" scoped lang="less" />
