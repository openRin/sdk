import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { LayoutDashboard, ListChecks, Settings } from "lucide-vue-next";
import { defineAsyncComponent } from "vue";
import AdminSystemNotices from "./admin/AdminSystemNotices.vue";
import DashboardPage from "./admin/DashboardPage.vue";
import UnifiedTaskOverlay from "./admin/UnifiedTaskOverlay.vue";

const AdvancedSettingsSection = defineAsyncComponent(
  () => import("./admin/AdvancedSettingsSection.vue"),
);
const GeneralSettingsSection = defineAsyncComponent(
  () => import("./admin/GeneralSettingsSection.vue"),
);
const NavigationSettingsSection = defineAsyncComponent(
  () => import("./admin/NavigationSettingsSection.vue"),
);
const AdminMenuSettingsSection = defineAsyncComponent(
  () => import("./admin/AdminMenuSettingsSection.vue"),
);

export const adminConsoleAdminPlugin = defineAdminPlugin({
  id: "admin-console",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addRoute({
        path: "",
        name: "dashboard",
        component: DashboardPage,
        meta: {
          titleKey: "admin.dashboard",
          skeleton: "dashboard",
        },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/settings",
        name: "settings",
        component: () => import("./admin/SettingsPage.vue"),
        meta: {
          titleKey: "admin.settings",
          adminOnly: true,
          flush: true,
          skeleton: "form",
        },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "dashboard",
        labelKey: "admin.dashboard",
        to: "/",
        icon: LayoutDashboard,
        section: "overview",
        order: 1,
        showProvenance: false,
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/tasks",
        name: "tasks",
        component: () => import("./admin/TasksPage.vue"),
        meta: {
          titleKey: "admin.tasks",
          skeleton: "list",
        },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "tasks",
        labelKey: "admin.tasks",
        to: "/tasks",
        icon: ListChecks,
        section: "system",
        order: 35,
        showProvenance: false,
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "settings",
        labelKey: "admin.settings",
        to: "/settings",
        icon: Settings,
        section: "system",
        order: 40,
        adminOnly: true,
        showProvenance: false,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "general-settings",
        component: GeneralSettingsSection,
        order: 1,
        titleKey: "adminSettings.generalSection",
        group: "general",
        keywords: [
          "site",
          "name",
          "avatar",
          "favicon",
          "footer",
          "head",
          "meta",
          "analytics",
          "script",
          "html",
          "css",
          "locale",
          "language",
          "timezone",
        ],
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "navigation-settings",
        component: NavigationSettingsSection,
        order: 2,
        titleKey: "adminSettings.navSection",
        group: "general",
        keywords: ["nav", "menu", "header", "link"],
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "admin-menu-settings",
        component: AdminMenuSettingsSection,
        order: 3,
        titleKey: "adminSettings.adminMenuSection",
        group: "general",
        keywords: ["admin", "sidebar", "menu", "drag", "group", "folder", "后台", "侧边栏", "菜单"],
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "advanced-settings",
        component: AdvancedSettingsSection,
        order: 90,
        titleKey: "adminSettings.advancedSection",
        group: "general",
        keywords: ["cors", "origin", "advanced"],
      }),
    );
    ctx.onDispose(
      admin.addSlot("shell:notices", {
        id: "system-notices",
        component: AdminSystemNotices,
        order: 10,
      }),
    );
    ctx.onDispose(
      admin.addSlot("root:overlay", {
        id: "unified-task-overlay",
        component: UnifiedTaskOverlay,
        order: 15,
      }),
    );
  },
});

export default adminConsoleAdminPlugin;
