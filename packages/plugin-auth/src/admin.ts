import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { KeyRound, UserCog } from "lucide-vue-next";
import SidebarUserFooter from "./admin/SidebarUserFooter.vue";

export const authAdminPlugin = defineAdminPlugin({
  id: "auth",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addRootRoute({
        path: "/login",
        name: "login",
        component: () => import("./admin/LoginPage.vue"),
      }),
    );
    ctx.onDispose(
      admin.addRootRoute({
        path: "/setup",
        name: "setup",
        component: () => import("./admin/SetupPage.vue"),
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/users",
        name: "users",
        component: () => import("./admin/UsersPage.vue"),
        meta: { permission: "users:manage", titleKey: "admin.users", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/tokens",
        name: "tokens",
        component: () => import("./admin/TokensPage.vue"),
        meta: { titleKey: "admin.tokens", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/profile",
        name: "profile",
        component: () => import("./admin/ProfilePage.vue"),
        meta: { titleKey: "adminProfile.title", skeleton: "form" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "users",
        labelKey: "admin.users",
        to: "/users",
        icon: UserCog,
        section: "system",
        permission: "users:manage",
        order: 15,
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "tokens",
        labelKey: "admin.tokens",
        to: "/tokens",
        icon: KeyRound,
        section: "system",
        order: 20,
      }),
    );
    ctx.onDispose(
      admin.addSlot("sidebar:footer", {
        id: "auth-user-footer",
        component: SidebarUserFooter,
        order: 10,
      }),
    );
  },
});

export default authAdminPlugin;
