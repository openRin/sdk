import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { defineAsyncComponent } from "vue";
import { loadOAuthOidcAdminLocale } from "./i18n/admin-async.ts";

const OAuthOidcSettingsSection = defineAsyncComponent(
  () => import("./admin/OAuthOidcSettingsSection.vue"),
);

export const oauthOidcAdminPlugin = defineAdminPlugin({
  id: "oauth-oidc",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadOAuthOidcAdminLocale));
    ctx.onDispose(
      admin.addMessages("en", { adminModules: { mod_oauth_oidc: "Generic OAuth2 / OIDC" } }),
    );
    ctx.onDispose(
      admin.addMessages("zh-CN", { adminModules: { mod_oauth_oidc: "通用 OAuth2 / OIDC 登录" } }),
    );
    ctx.onDispose(
      admin.addMessages("zh-TW", { adminModules: { mod_oauth_oidc: "通用 OAuth2 / OIDC 登入" } }),
    );
    ctx.onDispose(
      admin.addMessages("ja", { adminModules: { mod_oauth_oidc: "汎用 OAuth2 / OIDC ログイン" } }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "oauth-oidc-settings",
        component: OAuthOidcSettingsSection,
        order: 55,
        titleKey: "oauthOidc.sectionTitle",
        group: "security",
        keywords: [
          "oauth",
          "oauth2",
          "oidc",
          "sso",
          "github",
          "google",
          "microsoft",
          "discord",
          "gitlab",
          "authentik",
          "login",
        ],
      }),
    );
  },
});

export default oauthOidcAdminPlugin;
