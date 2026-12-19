<script setup lang="ts">
import { coreApi, sessionState, useAdminI18n } from "@openrin/admin-runtime";
import { AdminSkeleton, PluginSlot } from "@openrin/admin-ui";
import {
  type FeatureManifest,
  type HealthResponse,
  resolveLocalizedMetadata,
  type SiteBootstrapResponse,
} from "@openrin/contracts";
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

const { t, tryT, locale } = useAdminI18n();
const health = ref<HealthResponse | null>(null);
const bootstrap = ref<SiteBootstrapResponse | null>(null);
const moduleManifests = ref<FeatureManifest[]>(coreApi.peekAdminSettings()?.moduleManifests ?? []);
const loading = ref(true);

const manifestById = computed(() => new Map(moduleManifests.value.map((m) => [m.id, m])));

function getModuleLabel(id: string): string {
  const manifest = manifestById.value.get(id);
  if (manifest) {
    const resolved = resolveLocalizedMetadata(manifest, locale.value);
    if (resolved.name !== manifest.name) return resolved.name;
  }
  return tryT(`adminModules.mod_${id.replaceAll("-", "_")}`) ?? (manifest?.name || id);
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
const cachedBootstrap = coreApi.peekSiteBootstrap();

if (cachedHealth) health.value = cachedHealth;
if (cachedBootstrap) bootstrap.value = cachedBootstrap;
if (cachedHealth && cachedBootstrap) {
  loading.value = false;
}

onMounted(async () => {
  try {
    const isAdmin = sessionState.user?.role === "admin";
    const [healthRes, siteRes, settingsRes] = await Promise.all([
      coreApi.getHealth(),
      coreApi.getSiteBootstrap(),
      isAdmin ? coreApi.getAdminSettings().catch(() => null) : Promise.resolve(null),
    ]);
    health.value = healthRes;
    bootstrap.value = siteRes;
    if (settingsRes?.moduleManifests) {
      moduleManifests.value = settingsRes.moduleManifests;
    }
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <AdminSkeleton v-if="loading" variant="dashboard" />

  <RinColumn v-else :gap="6">
    <PluginSlot v-if="sessionState.user?.role === 'admin'" name="dashboard:widgets" />

    <RinCard variant="elevated" padding="md">
      <RinColumn :gap="2">
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("admin.systemHealth") }}</span>
        <RinRow :gap="2" align="center">
          <RinBadge :tone="health?.ok ? 'success' : 'warning'">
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
              <RinBadge :tone="item.tone" style="flex-shrink: 0;">
                {{ item.statusText }}
              </RinBadge>
            </RinRow>
          </RinColumn>
        </RinColumn>
      </RinCard>

      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="3">
          <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("admin.enabledModules") }}</h2>
          <RinRow :gap="2" wrap>
            <RinBadge
              v-for="(enabled, id) in bootstrap?.site.modules"
              :key="id"
              :tone="enabled ? 'accent' : 'muted'"
            >
              {{ getModuleLabel(String(id)) }} · {{ enabled ? t("adminDashboard.on") : t("adminDashboard.off") }}
            </RinBadge>
          </RinRow>
        </RinColumn>
      </RinCard>
    </RinGrid>
  </RinColumn>
</template>
