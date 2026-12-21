<script setup lang="ts">
import {
  adminBootstrapState,
  coreApi,
  hasLoadedModuleStates,
  loadAdminBootstrap,
  moduleStates,
  sessionState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSkeleton, PluginSlot } from "@openrin/admin-ui";
import type { HealthResponse } from "@openrin/contracts";
import { RENDER_VERSION } from "@openrin/markdown/types";
import { RinBadge, RinCard, RinColumn, RinGrid, RinRow } from "@openrin/ui";
import { computed, onMounted, ref } from "vue";

const ALL_BINDING_KEYS = [
  "db",
  "r2",
  "siteMirror",
  "queue",
  "images",
  "rateLimiter",
  "ai",
  "analyticsEngine",
  "email",
] as const;

const DEFAULT_VISIBLE_BINDINGS = [
  "db",
  "r2",
  "queue",
  "images",
  "rateLimiter",
  "ai",
  "analyticsEngine",
  "email",
] as const;

const { t, tryT } = useAdminI18n();
const health = ref<HealthResponse | null>(null);
const loading = ref(true);

const enabledModules = computed(
  () =>
    adminBootstrapState.site?.modules ??
    coreApi.peekSiteBootstrap()?.site.modules ??
    (hasLoadedModuleStates.value ? moduleStates.value : null),
);

const moduleSummary = computed(() => {
  const map = enabledModules.value;
  if (!map) return { enabled: 0, total: 0 };
  const values = Object.values(map);
  return { enabled: values.filter(Boolean).length, total: values.length };
});

function getModuleLabel(id: string): string {
  return (
    tryT(`adminModules.mod_${id.replaceAll("-", "_")}`) ??
    adminBootstrapState.moduleLabels[id] ??
    id
  );
}

interface BindingStatusRow {
  id: (typeof ALL_BINDING_KEYS)[number];
  label: string;
  tone: "success" | "warning" | "muted";
  statusText: string;
}

const bindingRows = computed<BindingStatusRow[]>(() => {
  const b = health.value?.bindings;
  const names = health.value?.bindingNames;
  const declaredBindings = (health.value as { declaredBindings?: readonly string[] } | null)
    ?.declaredBindings;
  const visibleKeys = new Set<string>(
    declaredBindings !== undefined ? declaredBindings : DEFAULT_VISIBLE_BINDINGS,
  );
  for (const key of ALL_BINDING_KEYS) {
    if (b?.[key]) visibleKeys.add(key);
  }

  const boundLabel = (name?: string | null) =>
    name ? `${t("adminDashboard.bound")} · ${name}` : t("adminDashboard.bound");

  const rows: BindingStatusRow[] = [
    {
      id: "db",
      label: t("adminDashboard.bindingDb"),
      tone: b?.db ? "success" : "warning",
      statusText: b?.db ? t("adminDashboard.connected") : t("adminDashboard.missing"),
    },
    {
      id: "r2",
      label: t("adminDashboard.bindingR2"),
      tone: b?.r2 ? "success" : "muted",
      statusText: b?.r2 ? boundLabel(names?.r2) : t("adminDashboard.s3Fallback"),
    },
    {
      id: "siteMirror",
      label: t("adminDashboard.bindingSiteMirror"),
      tone: b?.siteMirror ? "success" : "muted",
      statusText: b?.siteMirror
        ? boundLabel(names?.siteMirror)
        : t("adminDashboard.siteMirrorFallback"),
    },
    {
      id: "queue",
      label: t("adminDashboard.bindingQueue"),
      tone: b?.queue ? "success" : "warning",
      statusText: b?.queue ? boundLabel(names?.queue) : t("adminDashboard.missing"),
    },
    {
      id: "images",
      label: t("adminDashboard.bindingImages"),
      tone: b?.images ? "success" : "muted",
      statusText: b?.images ? boundLabel(names?.images) : t("adminDashboard.imagesFallback"),
    },
    {
      id: "rateLimiter",
      label: t("adminDashboard.bindingRateLimiter"),
      tone: b?.rateLimiter ? "success" : "muted",
      statusText: b?.rateLimiter
        ? boundLabel(names?.rateLimiter)
        : t("adminDashboard.rateLimiterFallback"),
    },
    {
      id: "ai",
      label: t("adminDashboard.bindingAi"),
      tone: b?.ai ? "success" : "muted",
      statusText: b?.ai ? boundLabel(names?.ai) : t("adminDashboard.aiFallback"),
    },
    {
      id: "analyticsEngine",
      label: t("adminDashboard.bindingAnalyticsEngine"),
      tone: b?.analyticsEngine ? "success" : "muted",
      statusText: b?.analyticsEngine
        ? boundLabel(names?.analyticsEngine)
        : t("adminDashboard.analyticsEngineFallback"),
    },
    {
      id: "email",
      label: t("adminDashboard.bindingEmail"),
      tone: b?.email ? "success" : "muted",
      statusText: b?.email ? boundLabel(names?.email) : t("adminDashboard.emailFallback"),
    },
  ];

  return rows.filter((row) => visibleKeys.has(row.id));
});

const cachedHealth = coreApi.peekHealth();

if (cachedHealth) {
  health.value = cachedHealth;
  loading.value = false;
}

onMounted(async () => {
  try {
    const [healthRes] = await Promise.all([
      coreApi.getHealth(),
      adminBootstrapState.site || hasLoadedModuleStates.value
        ? Promise.resolve(null)
        : loadAdminBootstrap().catch(() => null),
    ]);
    health.value = healthRes;
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <RinColumn :gap="6">
    <PluginSlot v-if="sessionState.user?.role === 'admin'" name="dashboard:widgets" />

    <AdminSkeleton v-if="loading" variant="dashboard" />

    <template v-else>
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("admin.systemHealth") }}</span>
          <RinRow :gap="2" align="center">
            <RinBadge variant="dot" :tone="health?.ok ? 'success' : 'warning'">
              {{ health?.ok ? t("adminDashboard.healthy") : t("adminDashboard.degraded") }}
            </RinBadge>
            <span class="rin-text" data-size="xs" data-tone="muted">
              v{{ health?.version }} · {{ t("adminDashboard.renderEngineVersion", { version: RENDER_VERSION }) }}
            </span>
          </RinRow>
        </RinColumn>
      </RinCard>

      <RinGrid :cols="2" :gap="4">
        <RinCard variant="elevated" padding="md">
          <RinColumn :gap="3">
            <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("admin.bindings") }}</h2>
            <RinColumn :gap="2" class="rin-text" data-size="xs">
              <RinRow
                v-for="item in bindingRows"
                :key="item.id"
                align="center"
                justify="between"
                :gap="2"
              >
                <span class="rin-text" data-truncate="true">{{ item.label }}</span>
                <RinBadge variant="dot" :tone="item.tone" style="flex-shrink: 0;">
                  {{ item.statusText }}
                </RinBadge>
              </RinRow>
            </RinColumn>
          </RinColumn>
        </RinCard>

        <RinCard variant="elevated" padding="md">
          <RinColumn :gap="3">
            <RinRow align="center" justify="between" :gap="2">
              <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("admin.enabledModules") }}</h2>
              <span v-if="moduleSummary.total > 0" class="rin-text" data-size="xs" data-tone="muted" style="font-variant-numeric: tabular-nums;">
                {{ moduleSummary.enabled }} / {{ moduleSummary.total }}
              </span>
            </RinRow>
            <RinGrid :cols="2" :gap="2">
              <RinBadge
                v-for="(enabled, id) in enabledModules"
                :key="id"
                variant="dot"
                :tone="enabled ? 'success' : 'muted'"
              >
                {{ getModuleLabel(String(id)) }}
              </RinBadge>
            </RinGrid>
          </RinColumn>
        </RinCard>
      </RinGrid>
    </template>
  </RinColumn>
</template>
