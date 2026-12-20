<script setup lang="ts">
import { coreApi, useAdminI18n } from "@openrin/admin-runtime";
import { resolveLocalizedMetadata, type SiteBootstrapResponse } from "@openrin/contracts";
import { RinCard, RinColumn } from "@openrin/ui";
import { computed, onMounted, ref } from "vue";

const { t, tryT, locale } = useAdminI18n();
const bootstrap = ref<SiteBootstrapResponse | null>(coreApi.peekSiteBootstrap() ?? null);

const activeThemeName = computed(() => {
  const id = bootstrap.value?.site?.activeThemeId;
  if (!id) return "";
  const theme = bootstrap.value?.themes?.find((item) => item.id === id);
  if (theme) {
    const resolved = resolveLocalizedMetadata(theme, locale.value);
    if (resolved.name !== theme.name) return resolved.name;
  }
  return tryT(`adminThemes.name_${id}`) ?? theme?.name ?? id;
});

onMounted(async () => {
  if (!bootstrap.value) {
    bootstrap.value = await coreApi.getSiteBootstrap().catch(() => null);
  }
});
</script>

<template>
  <RinCard v-if="bootstrap?.site" variant="elevated" padding="md">
    <RinColumn :gap="1">
      <span class="rin-text" data-size="xs" data-tone="muted">{{ t("admin.activeTheme") }}</span>
      <span class="rin-text" data-size="md" data-weight="semibold">{{ activeThemeName }}</span>
      <span class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminDashboard.registeredThemes", { count: bootstrap.themes?.length ?? 0 }) }}
      </span>
    </RinColumn>
  </RinCard>
</template>
