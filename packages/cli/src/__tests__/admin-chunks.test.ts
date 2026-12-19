import { describe, expect, test } from "bun:test";
import { createAdminCodeSplittingGroups, matchAdminChunkGroup } from "../lib/admin-chunks.ts";

describe("admin SPA codeSplitting groups", () => {
  test("groups @openrin/ui, @openrin/admin-ui, lucide-vue-next, and plugin boot entries", () => {
    expect(matchAdminChunkGroup("/app/node_modules/@openrin/ui/components/RinButton.vue")).toBe(
      "admin-ui",
    );
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/admin-ui/components/AdminCard.vue"),
    ).toBe("admin-ui");
    expect(matchAdminChunkGroup("/app/node_modules/lucide-vue-next/dist/esm/icons/plus.js")).toBe(
      "admin-icons",
    );
    expect(matchAdminChunkGroup("/app/plugins/entries/src/admin.ts")).toBe("admin-plugins-boot");
    expect(matchAdminChunkGroup("/app/node_modules/@openrin/plugin-themes/admin.js")).toBe(
      "admin-plugins-boot",
    );
    expect(matchAdminChunkGroup("/app/node_modules/@openrin/plugin-themes/dist/admin.js")).toBe(
      "admin-plugins-boot",
    );
    expect(matchAdminChunkGroup("/app/node_modules/@openrin/plugin-mailbox/src/admin.ts")).toBe(
      "admin-plugins-boot",
    );
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/plugin-entry-notice/src/admin.ts"),
    ).toBe("admin-plugins-boot");
    expect(matchAdminChunkGroup("/app/node_modules/third-party-plugin/src/admin.ts")).toBe(
      "admin-plugins-boot",
    );
    expect(matchAdminChunkGroup("/app/plugins/media/src/i18n/admin-async.ts")).toBe(
      "admin-plugins-boot",
    );
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/plugin-mailbox/src/admin/MailboxPage.vue"),
    ).toBeNull();
  });

  test("folds tiny runtime helpers and non-locale @openrin/admin-runtime into admin-ui", () => {
    expect(matchAdminChunkGroup("\0rolldown/runtime.js")).toBe("admin-ui");
    expect(matchAdminChunkGroup("/app/rolldown-runtime-P3Pd_6ND.js")).toBe("admin-ui");
    expect(matchAdminChunkGroup("\0plugin-vue:export-helper")).toBe("admin-ui");
    expect(
      matchAdminChunkGroup(
        "/app/node_modules/@openrin/plugin-admin-console/_plugin-vue_export-helper-BDNMzG2s.js",
      ),
    ).toBe("admin-ui");
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/admin-runtime/lib/topbar-link.js"),
    ).toBe("admin-ui");
    expect(matchAdminChunkGroup("/app/packages/admin-runtime/src/lib/topbar-link.ts")).toBe(
      "admin-ui",
    );
    expect(matchAdminChunkGroup("/app/node_modules/@openrin/admin-runtime/lib/session.js")).toBe(
      "admin-ui",
    );
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/admin-runtime/composables/usePolling.js"),
    ).toBe("admin-ui");
  });

  test("groups per-locale dictionaries and prebuilt plugin locale chunks separately", () => {
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/i18n/dictionaries/zh-CN/admin-core.js"),
    ).toBe("admin-locale-zh-CN");
    expect(matchAdminChunkGroup("/app/node_modules/@openrin/i18n/errors/zh-TW.js")).toBe(
      "admin-locale-zh-TW",
    );
    expect(matchAdminChunkGroup("/app/plugins/comments/src/i18n/dictionaries/en/admin.ts")).toBe(
      "admin-locale-en",
    );
    expect(matchAdminChunkGroup("/app/plugins/tags/src/i18n/dictionaries/ja/admin.ts")).toBe(
      "admin-locale-ja",
    );
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/admin-runtime/i18n/dictionaries/en.js"),
    ).toBe("admin-locale-en");
    expect(matchAdminChunkGroup("/app/packages/admin-runtime/src/i18n/dictionaries/zh-CN.ts")).toBe(
      "admin-locale-zh-CN",
    );
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/plugin-oauth-oidc/dist/zh-CN-D7dl5p9B.js"),
    ).toBe("admin-locale-zh-CN");
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/plugin-oauth-oidc/zh-TW-hjcf-kJU.js"),
    ).toBe("admin-locale-zh-TW");
    expect(matchAdminChunkGroup("/app/packages/plugin-oauth-oidc/dist/en-DDl-kT38.js")).toBe(
      "admin-locale-en",
    );
    expect(matchAdminChunkGroup("/app/packages/plugin-oauth-oidc/dist/ja-CvSK42tr.js")).toBe(
      "admin-locale-ja",
    );
    expect(
      matchAdminChunkGroup(
        "/app/node_modules/@openrin/plugin-oauth-oidc/OAuthOidcSettingsSection-D9FwgWYM.js",
      ),
    ).toBeNull();
    expect(
      matchAdminChunkGroup("/app/packages/blog-admin/src/components/MarkdownEditor.vue"),
    ).toBeNull();
    expect(matchAdminChunkGroup("/app/plugins/media/src/lib/image-compressor.ts")).toBeNull();

    const groups = createAdminCodeSplittingGroups();
    const localePriority = groups.find((g) => g.name === "admin-locale-en")?.priority ?? 0;
    const uiPriority = groups.find((g) => g.name === "admin-ui")?.priority ?? 0;
    expect(localePriority).toBeGreaterThan(uiPriority);
  });
});
