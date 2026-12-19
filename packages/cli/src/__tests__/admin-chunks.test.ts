import { describe, expect, test } from "bun:test";
import { matchAdminChunkGroup } from "../lib/admin-chunks.ts";

describe("admin SPA codeSplitting groups", () => {
  test("groups @openrin/ui, @openrin/admin-ui, lucide-vue-next, and plugin boot entries", () => {
    expect(matchAdminChunkGroup("/app/node_modules/@openrin/ui/components/RinButton.vue")).toBe(
      "admin-ui",
    );
    expect(matchAdminChunkGroup("/app/node_modules/@openrin/admin-ui/components/AdminCard.vue")).toBe(
      "admin-ui",
    );
    expect(matchAdminChunkGroup("/app/node_modules/lucide-vue-next/dist/esm/icons/plus.js")).toBe(
      "admin-icons",
    );
    expect(matchAdminChunkGroup("/app/plugins/entries/src/admin.ts")).toBe("admin-plugins-boot");
    expect(matchAdminChunkGroup("/app/node_modules/@openrin/plugin-themes/admin.js")).toBe(
      "admin-plugins-boot",
    );
    expect(matchAdminChunkGroup("/app/plugins/media/src/i18n/admin-async.ts")).toBe(
      "admin-plugins-boot",
    );
  });

  test("groups per-locale dictionaries separately without merging heavy @openrin/blog-admin modules", () => {
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/i18n/dictionaries/zh-CN/admin-core.js"),
    ).toBe("admin-locale-zh-CN");
    expect(
      matchAdminChunkGroup("/app/node_modules/@openrin/i18n/errors/zh-TW.js"),
    ).toBe("admin-locale-zh-TW");
    expect(matchAdminChunkGroup("/app/plugins/comments/src/i18n/dictionaries/en/admin.ts")).toBe(
      "admin-locale-en",
    );
    expect(matchAdminChunkGroup("/app/plugins/tags/src/i18n/dictionaries/ja/admin.ts")).toBe(
      "admin-locale-ja",
    );
    expect(
      matchAdminChunkGroup("/app/packages/blog-admin/src/components/MarkdownEditor.vue"),
    ).toBeNull();
    expect(matchAdminChunkGroup("/app/plugins/media/src/lib/image-compressor.ts")).toBeNull();
  });
});
