<script setup lang="ts">
import { AdminSkeleton, PluginProvenancePopover, PluginSlot } from "@openrin/admin-ui";
import { RinButton, RinLocaleMenu, RinRow } from "@openrin/ui";
import { ChevronRight, ExternalLink, Folder, Globe, Menu, Moon, Sun, X } from "lucide-vue-next";
import { RouterLink } from "vue-router";
import { routeNavigationState } from "../router/index.ts";
import { useAdminShell } from "./use-admin-shell.ts";

const {
  t,
  localeMenuItems,
  setLocale,
  isDark,
  mobileNavOpen,
  siteBrandName,
  user,
  isAdminUser,
  isWideRoute,
  isFlushRoute,
  pageTitle,
  topbarPublicLink,
  navGroups,
  isFolderOpen,
  toggleFolder,
  isNavActive,
  toggleDark,
} = useAdminShell();
</script>

<template>
  <div v-if="user" class="admin-shell">
    <Transition name="admin-drawer-fade">
      <div
        v-if="mobileNavOpen"
        class="admin-drawer-backdrop"
        aria-hidden="true"
        @click="mobileNavOpen = false"
      />
    </Transition>

    <aside class="admin-sidebar" :data-open="mobileNavOpen ? 'true' : undefined">
      <div class="admin-sidebar-header">
        <span class="admin-brand">{{ siteBrandName }}</span>
        <RinButton
          variant="ghost"
          size="sm"
          class="admin-mobile-only"
          :aria-label="t('common.closeMenu')"
          :title="t('common.closeMenu')"
          @click="mobileNavOpen = false"
        >
          <X :size="16" />
        </RinButton>
      </div>

      <nav class="admin-nav">
        <div
          v-for="(group, groupIdx) in navGroups"
          :key="group.id"
          class="admin-nav-group"
          :data-collapsible="group.collapsible ? 'true' : undefined"
          :data-has-divider="groupIdx > 0 && (group.titleKey || (!group.collapsible && !navGroups[groupIdx - 1]?.collapsible)) ? 'true' : undefined"
        >
          <button
            v-if="group.collapsible"
            type="button"
            class="admin-nav-folder-toggle"
            :aria-expanded="isFolderOpen(group) ? 'true' : 'false'"
            @click="toggleFolder(group)"
          >
            <Folder :size="15" class="admin-nav-folder-icon" />
            <span class="admin-nav-label">{{ group.title }}</span>
            <ChevronRight
              :size="14"
              class="admin-nav-folder-chevron"
              :data-open="isFolderOpen(group) ? 'true' : undefined"
            />
          </button>
          <span v-else-if="group.titleKey" class="admin-nav-group-label">{{ t(group.titleKey) }}</span>
          <span v-else-if="group.title" class="admin-nav-group-label">{{ group.title }}</span>

          <div
            v-show="!group.collapsible || isFolderOpen(group)"
            :class="group.collapsible ? 'admin-nav-folder-children' : 'admin-nav-group-items'"
          >
            <div
              v-for="item in group.items"
              :key="item.to"
              class="admin-nav-row"
              :data-has-provenance="
                isAdminUser && item.pluginId && item.pluginId !== 'admin-console' ? 'true' : undefined
              "
            >
              <RouterLink
                :to="item.to"
                class="admin-nav-link"
                :data-active="isNavActive(item.to) ? 'true' : undefined"
              >
                <component :is="item.icon" :size="16" />
                <span class="admin-nav-label">{{ item.label }}</span>
              </RouterLink>
              <div
                v-if="isAdminUser && item.pluginId && item.pluginId !== 'admin-console'"
                class="admin-nav-provenance"
              >
                <PluginProvenancePopover :plugin-id="item.pluginId" :size="13" align="start" />
              </div>
            </div>
          </div>
        </div>
      </nav>

      <PluginSlot
        name="sidebar:footer"
        :slot-props="{ closeMobileNav: () => { mobileNavOpen = false; } }"
      />
    </aside>

    <div class="admin-workspace">
      <div v-if="routeNavigationState.pending" class="admin-nav-progress" aria-hidden="true" />
      <header class="admin-topbar">
        <RinRow :gap="2" align="center" class="admin-topbar-title">
          <RinButton
            variant="ghost"
            size="sm"
            class="admin-mobile-only"
            :aria-label="t('common.openMenu')"
            :title="t('common.openMenu')"
            :aria-expanded="mobileNavOpen ? 'true' : 'false'"
            @click="mobileNavOpen = true"
          >
            <Menu :size="18" />
          </RinButton>
          <h1 class="rin-text" data-size="sm" data-weight="semibold" data-truncate="true">
            {{ pageTitle }}
          </h1>
        </RinRow>
        <RinRow :gap="2" align="center" style="flex-shrink: 0;">
          <PluginSlot name="header:actions" />
          <RinButton
            as="a"
            :href="topbarPublicLink?.href || '/'"
            target="_blank"
            rel="noopener noreferrer"
            variant="secondary"
            size="sm"
            :title="topbarPublicLink?.title || topbarPublicLink?.label || t('admin.publicSite')"
            :aria-label="topbarPublicLink?.label || t('admin.publicSite')"
          >
            <ExternalLink v-if="topbarPublicLink?.icon === 'external-link'" :size="14" />
            <Globe v-else :size="14" />
            <span class="admin-topbar-site-label">{{ topbarPublicLink?.label || t("admin.publicSite") }}</span>
          </RinButton>
          <RinLocaleMenu :items="localeMenuItems" :aria-label="t('common.language')" @select="setLocale" />
          <RinButton
            variant="ghost"
            size="sm"
            :aria-label="isDark ? t('common.lightMode') : t('common.darkMode')"
            :title="isDark ? t('common.lightMode') : t('common.darkMode')"
            @click="toggleDark"
          >
            <Sun v-if="isDark" :size="16" />
            <Moon v-else :size="16" />
          </RinButton>
        </RinRow>
      </header>

      <main class="admin-main" :data-flush="isFlushRoute ? 'true' : undefined">
        <div
          class="admin-main-inner"
          :data-wide="isWideRoute || isFlushRoute ? 'true' : undefined"
          :data-flush="isFlushRoute ? 'true' : undefined"
        >
          <PluginSlot name="shell:notices" />
          <AdminSkeleton
            v-if="routeNavigationState.pending"
            :variant="routeNavigationState.targetSkeleton"
          />
          <RouterView v-else v-slot="{ Component, route: activeRoute }">
            <div :key="activeRoute.path" class="rin-route-view">
              <component :is="Component" />
            </div>
          </RouterView>
        </div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.rin-route-view {
  animation: rin-route-enter 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes rin-route-enter {
  from {
    opacity: 0;
    transform: translateY(3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .rin-route-view {
    animation: none;
  }
}
</style>
